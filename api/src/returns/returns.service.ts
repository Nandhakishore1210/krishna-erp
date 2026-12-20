import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PoolClient } from 'pg';
import { Ctx } from '../db/db.service';
import { audit } from '../common/audit';
import { StockService } from '../stock/stock.service';
import { SalesService } from '../sales/sales.service';

const LIVE = ['STARTED', 'IN_PROGRESS'];
export type ReturnLineIn = { invoiceLineId: string; qty: string } | { itemId: string; batchId?: string; qtyBase: string };
export interface ReturnIn { clientTxnId: string; customerId: string; tripId?: string; returnType: string; reason?: string; lines: ReturnLineIn[] }
export interface InspectIn { lines: { lineId: string; condition: 'SALEABLE' | 'DAMAGED' | 'EXPIRED'; credit?: string }[]; warehouseId?: string }

@Injectable()
export class ReturnsService {
  constructor(private stock: StockService, private sales: SalesService) {}

  /** Goods come back from a customer. They land in INSPECTION straight away (never in sellable stock) and wait for a manager. */
  async create(c: PoolClient, ctx: Ctx, i: ReturnIn) {
    const dup = (await c.query('SELECT id, return_no FROM returns WHERE client_txn_id=$1', [i.clientTxnId])).rows[0];
    if (dup) return { id: dup.id, returnNo: dup.return_no, duplicate: true };
    const customer = (await c.query('SELECT id FROM customers WHERE id=$1 AND is_active', [i.customerId])).rows[0];
    if (!customer) throw new NotFoundException('Customer not found, inactive, or not on your trip');
    let tripId: string | null = null;
    if (ctx.role === 'DRIVER') {
      const trip = (await c.query('SELECT id,status FROM trips WHERE id=$1 AND driver_id=$2', [i.tripId, ctx.userId])).rows[0];
      if (!trip) throw new NotFoundException('Trip not found');
      if (!LIVE.includes(trip.status)) throw new ConflictException(`Trip is ${trip.status}; start the trip first`);
      tripId = trip.id;
      if (i.lines.some(l => !('invoiceLineId' in l))) throw new ForbiddenException('Drivers can only return items from an invoice');
    } else if (i.tripId) tripId = (await c.query('SELECT id FROM trips WHERE id=$1', [i.tripId])).rows[0]?.id ?? null;

    const inspection = await this.stock.locationByType(c, 'INSPECTION');
    const id = randomUUID();
    const returnNo = (await c.query(`SELECT next_doc_no($1,'RET','RET',biz_today())`, [ctx.businessId])).rows[0].next_doc_no as string;
    const prepared: { lineId: string; itemId: string; packId: string | null; batchId: string | null; entered: string; base: string; proposed: string; invoiceLineId: string | null; cost: string | null }[] = [];
    let invoiceId: string | null = null;

    // order lines by id so two returns on the same invoice lock rows in the same order
    const invLines = i.lines.filter((l): l is { invoiceLineId: string; qty: string } => 'invoiceLineId' in l);
    const seen = new Set<string>(); for (const l of invLines) { if (seen.has(l.invoiceLineId)) throw new BadRequestException('An invoice line appears twice'); seen.add(l.invoiceLineId); }
    if (invLines.length) {
      const rows = (await c.query(`SELECT l.*, i.customer_id, i.status AS inv_status FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id WHERE l.id = ANY($1::uuid[])`, [invLines.map(l => l.invoiceLineId)])).rows;
      if (rows.length !== invLines.length) throw new NotFoundException('Invoice line not found');
      const invs = new Set(rows.map((r: any) => r.invoice_id)); if (invs.size !== 1) throw new BadRequestException('All returned items must come from one invoice');
      invoiceId = rows[0].invoice_id;
      if (rows[0].customer_id !== i.customerId) throw new BadRequestException('That invoice belongs to a different customer');
      if (rows[0].inv_status !== 'POSTED') throw new BadRequestException('That invoice is cancelled');
      await c.query('SELECT 1 FROM invoices WHERE id=$1 FOR UPDATE', [invoiceId]);            // serialise returns per invoice
      for (const l of invLines) {
        const r = rows.find((x: any) => x.id === l.invoiceLineId);
        const q = (await c.query(
          `SELECT COALESCE(SUM(rl.qty_entered),0)::text AS done, COALESCE(SUM(rl.proposed_credit),0)::text AS credited
           FROM return_lines rl JOIN returns rt ON rt.id=rl.return_id WHERE rl.invoice_line_id=$1 AND rt.status<>'CANCELLED'`, [r.id])).rows[0];
        const fits = (await c.query('SELECT ($1::numeric + $2::numeric <= $3::numeric) AS ok', [q.done, l.qty, r.qty_entered])).rows[0].ok;
        if (!fits) throw new ConflictException(`Cannot return ${l.qty}: only ${r.qty_entered} were sold and ${q.done} already returned`);
        const calc = (await c.query(
          `SELECT round($1::numeric*$2::numeric/$3::numeric,3)::text AS base,
                  LEAST(round($4::numeric*$2::numeric/$3::numeric,2), $4::numeric - $5::numeric)::text AS credit`, [r.qty_base, l.qty, r.qty_entered, r.line_total, q.credited])).rows[0];
        prepared.push({ lineId: randomUUID(), itemId: r.item_id, packId: r.pack_id, batchId: r.batch_id, entered: l.qty, base: calc.base, proposed: calc.credit, invoiceLineId: r.id, cost: r.unit_cost });
      }
    }
    for (const l of i.lines) if ('itemId' in l) {
      const item = await this.stock.getItem(c, l.itemId);
      if (item.track_batch && !l.batchId) throw new BadRequestException(`${item.name} is batch-tracked: batchId is required`);
      if (l.batchId && !(await c.query('SELECT 1 FROM batches WHERE id=$1 AND item_id=$2', [l.batchId, l.itemId])).rowCount) throw new NotFoundException('Batch not found for this item');
      prepared.push({ lineId: randomUUID(), itemId: l.itemId, packId: null, batchId: l.batchId ?? null, entered: l.qtyBase, base: l.qtyBase, proposed: '0', invoiceLineId: null, cost: item.avg_cost });
    }

    await c.query(
      `INSERT INTO returns (id,business_id,return_no,client_txn_id,customer_id,trip_id,invoice_id,return_type,reason,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [id, ctx.businessId, returnNo, i.clientTxnId, i.customerId, tripId, invoiceId, i.returnType, i.reason ?? null, ctx.userId]);
    for (const p of prepared) {
      await c.query(
        `INSERT INTO return_lines (id,business_id,return_id,invoice_line_id,item_id,pack_id,batch_id,qty_entered,qty_base,proposed_credit) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [p.lineId, ctx.businessId, id, p.invoiceLineId, p.itemId, p.packId, p.batchId, p.entered, p.base, p.proposed]);
      await this.stock.post(c, ctx, { itemId: p.itemId, batchId: p.batchId, locationId: inspection.id, qty: p.base, unitCost: p.cost, reason: 'SALE_RETURN', refType: 'RETURN', refId: id, refLineId: p.lineId, tripId });
    }
    const proposed = (await c.query('SELECT COALESCE(SUM(proposed_credit),0)::text s FROM return_lines WHERE return_id=$1', [id])).rows[0].s;
    await audit(c, ctx, 'CREATE', 'returns', id, null, { returnNo, customer: i.customerId, invoiceId, type: i.returnType, lines: prepared.length, proposedCredit: proposed });
    return { id, returnNo, proposedCredit: proposed };
  }

  /** Manager classifies every line; stock leaves INSPECTION for warehouse / damaged / expired and a credit note is issued. */
  async inspect(c: PoolClient, ctx: Ctx, id: string, b: InspectIn) {
    const r = (await c.query(`SELECT * FROM returns WHERE id=$1 FOR UPDATE`, [id])).rows[0];
    if (!r) throw new NotFoundException();
    if (r.status !== 'PENDING_INSPECTION') throw new ConflictException(`This return is already ${r.status.toLowerCase().replace('_', ' ')}`);
    const lines = (await c.query('SELECT * FROM return_lines WHERE return_id=$1', [id])).rows;
    const given = new Map(b.lines.map(l => [l.lineId, l])); if (given.size !== b.lines.length) throw new BadRequestException('A line appears twice');
    if (lines.length !== given.size || lines.some((l: any) => !given.has(l.id))) throw new BadRequestException('Give a decision for every line of the return');

    const inspection = await this.stock.locationByType(c, 'INSPECTION');
    const wh = b.warehouseId ? await this.stock.getLocation(c, b.warehouseId, ['WAREHOUSE', 'FACTORY', 'DEPOT']) : await this.stock.locationByType(c, 'WAREHOUSE');
    const dest: Record<string, { loc: any; reason: string }> = {
      SALEABLE: { loc: wh, reason: 'TRANSFER' }, DAMAGED: { loc: await this.stock.locationByType(c, 'DAMAGED'), reason: 'DAMAGE' }, EXPIRED: { loc: await this.stock.locationByType(c, 'EXPIRED'), reason: 'EXPIRY' } };
    const today = (await c.query('SELECT biz_today()::text d')).rows[0].d as string;
    let total = '0.00';
    for (const l of lines) {
      const d = given.get(l.id)!;
      let credit = l.proposed_credit as string;
      if (d.credit !== undefined) {
        const ok = (await c.query('SELECT ($1::numeric >= 0 AND $1::numeric <= $2::numeric) AS ok', [d.credit, l.proposed_credit])).rows[0].ok;
        if (!ok) throw new BadRequestException(`Credit for a line cannot exceed ${l.proposed_credit} (what the customer paid for it)`);
        credit = d.credit;
      }
      if (d.condition === 'SALEABLE' && l.batch_id) {
        const bt = (await c.query('SELECT expiry_date::text e FROM batches WHERE id=$1', [l.batch_id])).rows[0];
        if (bt?.e && bt.e < today) throw new BadRequestException('That batch has expired: classify it as EXPIRED, not saleable');
      }
      const to = dest[d.condition]; const out = to.reason === 'TRANSFER' ? 'TRANSFER_OUT' : to.reason, inn = to.reason === 'TRANSFER' ? 'TRANSFER_IN' : to.reason;
      const base = { itemId: l.item_id, batchId: l.batch_id, refType: 'RETURN_INSPECT', refId: id, refLineId: l.id, tripId: null };
      await this.stock.post(c, ctx, { ...base, locationId: inspection.id, qty: `-${l.qty_base}`, reason: out });
      await this.stock.post(c, ctx, { ...base, locationId: to.loc.id, qty: l.qty_base, reason: inn });
      await c.query('UPDATE return_lines SET condition=$2, credit=$3 WHERE id=$1', [l.id, d.condition, credit]);
      total = (await c.query('SELECT ($1::numeric+$2::numeric)::numeric(14,2)::text t', [total, credit])).rows[0].t;
    }
    let paymentId: string | null = null;
    if (Number(total) > 0) {
      const p = await this.sales.recordPayment(c, ctx, { customerId: r.customer_id, tripId: r.trip_id, amount: total, mode: 'CREDIT_NOTE', invoiceId: r.invoice_id ?? undefined,
        clientTxnId: null, series: 'CN', narration: `Credit note for return ${r.return_no}` });
      paymentId = p.id;
    }
    await c.query(`UPDATE returns SET status='INSPECTED', credit_amount=$2, credit_payment_id=$3, inspected_by=$4, inspected_at=now() WHERE id=$1`, [id, total, paymentId, ctx.userId]);
    await audit(c, ctx, 'INSPECT', 'returns', id, { status: 'PENDING_INSPECTION' }, { status: 'INSPECTED', credit: total, lines: b.lines });
    return { id, status: 'INSPECTED', creditAmount: total };
  }

  /** Only before inspection: the goods are still in the inspection area, so the intake is simply reversed. */
  async cancel(c: PoolClient, ctx: Ctx, id: string, reason: string) {
    const r = (await c.query(`SELECT * FROM returns WHERE id=$1 FOR UPDATE`, [id])).rows[0];
    if (!r) throw new NotFoundException();
    if (r.status !== 'PENDING_INSPECTION') throw new ConflictException('Only a return waiting for inspection can be cancelled');
    for (const m of (await c.query(`SELECT * FROM stock_movements WHERE ref_type='RETURN' AND ref_id=$1`, [id])).rows)
      await this.stock.post(c, ctx, { itemId: m.item_id, batchId: m.batch_id, locationId: m.location_id, qty: `-${m.qty}`, unitCost: m.unit_cost, reason: 'ADJUSTMENT', refType: 'RETURN_CANCEL', refId: id, refLineId: m.ref_line_id, tripId: m.trip_id });
    await c.query(`UPDATE returns SET status='CANCELLED', cancel_reason=$2 WHERE id=$1`, [id, reason]);
    await audit(c, ctx, 'CANCEL', 'returns', id, { status: 'PENDING_INSPECTION' }, { status: 'CANCELLED', reason });
    return { id, status: 'CANCELLED' };
  }
}
