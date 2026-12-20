import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Db, Ctx } from '../db/db.service';
import { Perm, Roles } from '../auth/guards';
import { ZodPipe, z, text, uuid, posQty, nonNegRate, posMoney, isoDate } from '../common/zod';
import { audit } from '../common/audit';
import { StockService } from '../stock/stock.service';

const vendorSchema = z.object({ name: text(120), phone: z.string().regex(/^[0-9+]{8,15}$/).optional(), gstin: z.string().regex(/^[0-9A-Z]{15}$/, 'GSTIN must be 15 characters').optional(), address: z.string().max(300).optional() });
const vendorPatch = z.object({ name: text(120), phone: z.string().regex(/^[0-9+]{8,15}$/).or(z.literal('')), gstin: z.string().regex(/^[0-9A-Z]{15}$/, 'GSTIN must be 15 characters').or(z.literal('')), address: z.string().max(300), isActive: z.boolean() }).partial().strict();
const purchaseSchema = z.object({
  vendorId: uuid, billNo: text(40), billDate: isoDate, locationId: uuid, clientTxnId: uuid.optional(),
  lines: z.array(z.object({ itemId: uuid, qty: posQty, rate: nonNegRate, gstRate: z.number().min(0).max(100).optional(), batchNo: z.string().max(40).optional(), expiryDate: isoDate.optional(), mfgDate: isoDate.optional() })).min(1).max(100),
});
const paySchema = z.object({ amount: posMoney, mode: z.enum(['CASH', 'UPI', 'BANK']), reference: z.string().max(80).optional() });
const cancelSchema = z.object({ reason: text(300) });

@Roles('ADMIN', 'MANAGER')
@Controller()
export class PurchasesController {
  constructor(private db: Db, private stock: StockService) {}

  @Get('vendors') vendors(@Req() req: any) {
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT v.*, COALESCE((SELECT SUM(credit-debit) FROM party_ledger WHERE party_type='VENDOR' AND party_id=v.id),0) AS payable FROM vendors v ORDER BY v.name`)).rows);
  }
  @Perm('purchase.manage') @Post('vendors')
  addVendor(@Req() req: any, @Body(new ZodPipe(vendorSchema)) b: z.infer<typeof vendorSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const { rows } = await c.query('INSERT INTO vendors (business_id,name,phone,gstin,address) VALUES ($1,$2,$3,$4,$5) RETURNING *', [ctx.businessId, b.name, b.phone ?? null, b.gstin ?? null, b.address ?? null]);
      await audit(c, ctx, 'CREATE', 'vendors', rows[0].id, null, rows[0]); return rows[0];
    });
  }

  @Perm('purchase.manage') @Patch('vendors/:id')
  updateVendor(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(vendorPatch)) b: z.infer<typeof vendorPatch>) {
    const ctx: Ctx = req.ctx; const keys = Object.keys(b);
    if (!keys.length) throw new BadRequestException('Nothing to update');
    const cm: Record<string, string> = { name: 'name', phone: 'phone', gstin: 'gstin', address: 'address', isActive: 'is_active' };
    return this.db.tx(ctx, async c => {
      const old = (await c.query('SELECT * FROM vendors WHERE id=$1 FOR UPDATE', [id])).rows[0]; if (!old) throw new NotFoundException();
      const { rows } = await c.query(`UPDATE vendors SET ${keys.map((k, i) => `${cm[k]}=$${i + 2}`).join(',')} WHERE id=$1 RETURNING *`, [id, ...keys.map(k => { const v = (b as any)[k]; return v === '' ? null : v; })]);
      await audit(c, ctx, 'UPDATE', 'vendors', id, old, rows[0]);
      return rows[0];
    });
  }

  /** Posting = stock in + avg-cost update + vendor payable, all in ONE transaction. */
  @Perm('purchase.manage') @Post('purchases')
  post(@Req() req: any, @Body(new ZodPipe(purchaseSchema)) b: z.infer<typeof purchaseSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      if (b.clientTxnId) {   // idempotent retry returns the original document
        const ex = (await c.query('SELECT id, purchase_no, total FROM purchase_invoices WHERE client_txn_id=$1', [b.clientTxnId])).rows[0];
        if (ex) return { id: ex.id, purchaseNo: ex.purchase_no, total: ex.total, duplicate: true };
      }
      if (!(await c.query('SELECT 1 FROM vendors WHERE id=$1 AND is_active', [b.vendorId])).rowCount) throw new NotFoundException('Vendor not found');
      await this.stock.getLocation(c, b.locationId, ['WAREHOUSE', 'FACTORY', 'DEPOT']);
      const id = randomUUID();
      const no = (await c.query(`SELECT next_doc_no($1,'PUR','PUR',$2::date)`, [ctx.businessId, b.billDate])).rows[0].next_doc_no;
      await c.query(`INSERT INTO purchase_invoices (id,business_id,purchase_no,vendor_id,bill_no,bill_date,location_id,total,client_txn_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,0,$8,$9)`,
        [id, ctx.businessId, no, b.vendorId, b.billNo, b.billDate, b.locationId, b.clientTxnId ?? null, ctx.userId]);
      // lock items in a stable order to avoid deadlocks between concurrent purchases
      const ordered = [...b.lines].sort((x, y) => x.itemId.localeCompare(y.itemId));
      for (const l of ordered) {
        const item = await this.stock.getItem(c, l.itemId, true);
        const gst = l.gstRate ?? Number(item.gst_rate);
        const lineId = randomUUID();
        const lt = (await c.query('SELECT round($1::numeric*$2::numeric*(1+$3::numeric/100),2)::text AS t', [l.qty, l.rate, gst])).rows[0].t;
        await c.query('INSERT INTO purchase_lines (id,purchase_id,item_id,qty_base,rate,gst_rate,line_total) VALUES ($1,$2,$3,$4,$5,$6,$7)', [lineId, id, l.itemId, l.qty, l.rate, gst, lt]);
        const batchId = await this.stock.resolveBatch(c, ctx, item, l, true);
        await this.stock.applyAvgCost(c, item.id, l.qty, l.rate);
        await this.stock.post(c, ctx, { itemId: item.id, batchId, locationId: b.locationId, qty: l.qty, unitCost: l.rate, reason: 'PURCHASE', refType: 'PURCHASE', refId: id, refLineId: lineId });
      }
      const total = (await c.query('UPDATE purchase_invoices SET total=(SELECT COALESCE(SUM(line_total),0) FROM purchase_lines WHERE purchase_id=$1) WHERE id=$1 RETURNING total', [id])).rows[0].total;
      await c.query(`INSERT INTO party_ledger (business_id,party_type,party_id,entry_date,credit,ref_type,ref_id,narration) VALUES ($1,'VENDOR',$2,$3,$4,'PURCHASE',$5,$6)`,
        [ctx.businessId, b.vendorId, b.billDate, total, id, `Purchase ${no} (bill ${b.billNo})`]);
      await audit(c, ctx, 'POST', 'purchase_invoices', id, null, { no, total, ...b });
      return { id, purchaseNo: no, total };
    });
  }

  /** Posted bills are never edited: cancel writes reversing stock + ledger rows. Fails if the stock was already used. */
  @Perm('purchase.manage') @Post('purchases/:id/cancel')
  cancel(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(cancelSchema)) b: z.infer<typeof cancelSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const p = (await c.query(`UPDATE purchase_invoices SET status='CANCELLED', cancel_reason=$2 WHERE id=$1 AND status='POSTED' RETURNING *`, [id, b.reason])).rows[0];
      if (!p) throw new BadRequestException('Purchase not found or already cancelled');
      for (const m of (await c.query(`SELECT * FROM stock_movements WHERE ref_type='PURCHASE' AND ref_id=$1 ORDER BY item_id`, [id])).rows) {
        await this.stock.post(c, ctx, { itemId: m.item_id, batchId: m.batch_id, locationId: m.location_id, qty: `-${m.qty}`, reason: 'ADJUSTMENT', refType: 'PURCHASE_CANCEL', refId: id, refLineId: m.ref_line_id });
      }
      await c.query(`INSERT INTO party_ledger (business_id,party_type,party_id,entry_date,debit,ref_type,ref_id,narration) VALUES ($1,'VENDOR',$2,current_date,$3,'PURCHASE_CANCEL',$4,$5)`,
        [ctx.businessId, p.vendor_id, p.total, id, `Cancelled ${p.purchase_no}: ${b.reason}`]);
      await audit(c, ctx, 'CANCEL', 'purchase_invoices', id, { status: 'POSTED' }, { status: 'CANCELLED', reason: b.reason });
      return { id, status: 'CANCELLED' };
    });
  }

  @Get('purchases') list(@Req() req: any) {
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT p.*, v.name AS vendor, l.name AS location FROM purchase_invoices p JOIN vendors v ON v.id=p.vendor_id JOIN locations l ON l.id=p.location_id ORDER BY p.created_at DESC LIMIT 200`)).rows);
  }
  @Get('purchases/:id') async one(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(req.ctx, async c => {
      const p = (await c.query('SELECT * FROM purchase_invoices WHERE id=$1', [id])).rows[0];
      if (!p) throw new NotFoundException();
      p.lines = (await c.query('SELECT pl.*, i.name AS item FROM purchase_lines pl JOIN items i ON i.id=pl.item_id WHERE purchase_id=$1', [id])).rows;
      return p;
    });
  }

  @Perm('purchase.manage') @Post('vendors/:id/payments')
  pay(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(paySchema)) b: z.infer<typeof paySchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      if (!(await c.query('SELECT 1 FROM vendors WHERE id=$1', [id])).rowCount) throw new NotFoundException('Vendor not found');
      const pid = randomUUID();
      await c.query('INSERT INTO vendor_payments (id,business_id,vendor_id,amount,mode,reference,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [pid, ctx.businessId, id, b.amount, b.mode, b.reference ?? null, ctx.userId]);
      await c.query(`INSERT INTO party_ledger (business_id,party_type,party_id,entry_date,debit,ref_type,ref_id,narration) VALUES ($1,'VENDOR',$2,current_date,$3,'VENDOR_PAYMENT',$4,$5)`,
        [ctx.businessId, id, b.amount, pid, `Payment ${b.mode}${b.reference ? ' ' + b.reference : ''}`]);
      await audit(c, ctx, 'CREATE', 'vendor_payments', pid, null, b);
      return { id: pid };
    });
  }
  @Get('vendors/:id/ledger') ledger(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT entry_date, narration, debit, credit, SUM(credit-debit) OVER (ORDER BY id) AS balance FROM party_ledger WHERE party_type='VENDOR' AND party_id=$1 ORDER BY id`, [id])).rows);
  }
}
