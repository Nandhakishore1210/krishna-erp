import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { randomUUID } from 'crypto';
import { Ctx } from '../db/db.service';
import { hasPerm } from '../auth/guards';
import { audit } from '../common/audit';
import { toMilli } from '../common/decimal';
import { StockService, allocateFifo } from '../stock/stock.service';

export interface InvoiceInput {
  clientTxnId: string; customerId: string; tripId?: string; locationId?: string; invoiceDate?: string; provisionalNo?: string;
  lines: { packId: string; qty: string; soldPrice?: string }[];
  payment?: { amount: string; mode: 'CASH' | 'UPI' | 'BANK'; reference?: string };
  overrideCredit?: boolean; offline?: boolean;
}
export interface PaymentInput { clientTxnId: string; customerId: string; tripId?: string; amount: string; mode: 'CASH' | 'UPI' | 'BANK'; reference?: string }
const LIVE = ['STARTED', 'IN_PROGRESS'];

@Injectable()
export class SalesService {
  constructor(private stock: StockService) {}

  /** Everything a sale changes, in the caller's single transaction: stock out (FIFO), invoice, price audit, customer ledger, payment. */
  async postInvoice(c: PoolClient, ctx: Ctx, i: InvoiceInput) {
    const dup = (await c.query('SELECT id, invoice_no, grand_total, payment_status FROM invoices WHERE client_txn_id=$1', [i.clientTxnId])).rows[0];
    if (dup) return { id: dup.id, invoiceNo: dup.invoice_no, grandTotal: dup.grand_total, paymentStatus: dup.payment_status, duplicate: true };

    const customer = (await c.query('SELECT * FROM customers WHERE id=$1 AND is_active FOR UPDATE', [i.customerId])).rows[0];   // row lock serialises one customer's sales (credit check is exact)
    if (!customer) throw new NotFoundException('Customer not found, inactive, or not on your trip');

    let trip: any = null, locationId: string;
    if (ctx.role === 'DRIVER') {
      if (!i.tripId) throw new BadRequestException('tripId is required');
      trip = (await c.query('SELECT * FROM trips WHERE id=$1 AND driver_id=$2 FOR UPDATE', [i.tripId, ctx.userId])).rows[0];
      if (!trip) throw new NotFoundException('Trip not found');
      if (!LIVE.includes(trip.status)) throw new ConflictException(`Trip is ${trip.status}; start the trip before selling`);
      if (!(await c.query('SELECT 1 FROM trip_areas WHERE trip_id=$1 AND area_id=$2', [trip.id, customer.area_id])).rowCount) throw new ForbiddenException('This customer is not in the areas of your trip');
      locationId = trip.vehicle_location_id;
    } else {
      if (!i.locationId) throw new BadRequestException('locationId is required');
      await this.stock.getLocation(c, i.locationId, ['WAREHOUSE', 'FACTORY', 'DEPOT', 'VEHICLE']);
      locationId = i.locationId;
      if (i.tripId) trip = (await c.query('SELECT * FROM trips WHERE id=$1', [i.tripId])).rows[0] ?? null;
    }

    const when = (await c.query(
      `SELECT d::text AS ts, (d AT TIME ZONE 'Asia/Kolkata')::date::text AS day, d BETWEEN now() - interval '14 days' AND now() + interval '5 minutes' AS ok
       FROM (SELECT COALESCE($1::timestamptz, now()) AS d) x`, [i.invoiceDate ?? null])).rows[0];
    if (!when.ok) throw new BadRequestException('invoiceDate must be within the last 14 days and not in the future');

    const id = randomUUID();
    const invoiceNo = (await c.query(`SELECT next_doc_no($1,'INV','INV',$2::date)`, [ctx.businessId, when.day])).rows[0].next_doc_no;
    await c.query(
      `INSERT INTO invoices (id,business_id,invoice_no,provisional_no,client_txn_id,invoice_date,customer_id,area_id,trip_id,driver_id,stock_location_id,subtotal,grand_total,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0,0,$12)`,
      [id, ctx.businessId, invoiceNo, i.provisionalNo ?? null, i.clientTxnId, when.ts, customer.id, customer.area_id, trip?.id ?? null, ctx.role === 'DRIVER' ? ctx.userId : null, locationId, ctx.userId]);

    for (const l of i.lines) {
      const pack = (await c.query(
        `SELECT p.id, p.name AS pack_name, p.conversion_qty, p.is_loose, it.id AS item_id, it.name AS item_name, it.allow_loose, it.gst_rate, it.avg_cost
         FROM item_packs p JOIN items it ON it.id = p.item_id WHERE p.id=$1 AND p.is_active AND it.is_active AND it.kind='FINISHED'`, [l.packId])).rows[0];
      if (!pack) throw new NotFoundException('Product pack not found or not sellable');
      if (pack.is_loose && !pack.allow_loose) throw new BadRequestException(`${pack.item_name} cannot be sold loose`);
      if (!pack.is_loose && toMilli(l.qty) % 1000n !== 0n) throw new BadRequestException(`${pack.item_name} (${pack.pack_name}) must be sold in whole packs`);

      const price = (await c.query(
        `SELECT price::text, min_price::text, max_discount_pct::text FROM price_list_items
         WHERE pack_id=$1 AND effective_from <= biz_today() AND (customer_type IS NULL OR customer_type=$2)
         ORDER BY (customer_type IS NOT NULL) DESC, effective_from DESC, created_at DESC LIMIT 1`, [pack.id, customer.type])).rows[0];
      if (!price) throw new BadRequestException(`No price set for ${pack.item_name} (${pack.pack_name})`);

      let sold = price.price, override: 'NOT_REQUIRED' | 'PENDING' | null = null;
      if (l.soldPrice !== undefined) {
        const cmp = (await c.query(
          `SELECT ($1::numeric <> $2::numeric) AS changed,
                  ($1::numeric < COALESCE($3::numeric, 0)) AS below_min,
                  ($4::numeric IS NOT NULL AND $2::numeric > 0 AND (($2::numeric - $1::numeric) / $2::numeric * 100) > $4::numeric) AS over_disc`,
          [l.soldPrice, price.price, price.min_price, price.max_discount_pct])).rows[0];
        if (cmp.changed) {
          if (ctx.role === 'DRIVER') throw new ForbiddenException('Drivers cannot change prices');
          sold = l.soldPrice;
          override = cmp.below_min || cmp.over_disc ? 'PENDING' : 'NOT_REQUIRED';
        }
      }

      const qtyBase = (await c.query('SELECT ($1::numeric * $2::numeric)::numeric(14,3)::text AS q', [l.qty, pack.conversion_qty])).rows[0].q as string;
      const allocs = await allocateFifo(c, pack.item_id, locationId, qtyBase, when.day);
      if (!allocs) throw new ConflictException(`Insufficient stock for ${pack.item_name}`);
      for (const a of allocs) {
        const lineId = randomUUID();
        const calc = (await c.query(
          `SELECT round($1::numeric / $2::numeric, 3)::text AS qe, round(round($1::numeric / $2::numeric, 3) * $3::numeric, 2)::text AS lt`, [a.qty, pack.conversion_qty, sold])).rows[0];
        await c.query(
          `INSERT INTO invoice_lines (id,business_id,invoice_id,item_id,pack_id,batch_id,qty_entered,qty_base,list_price,sold_price,gst_rate,line_total,unit_cost)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [lineId, ctx.businessId, id, pack.item_id, pack.id, a.batchId, calc.qe, a.qty, price.price, sold, pack.gst_rate, calc.lt, pack.avg_cost]);
        if (override) await c.query(
          `INSERT INTO price_overrides (business_id,invoice_line_id,original_price,modified_price,changed_by,approval_status) VALUES ($1,$2,$3,$4,$5,$6)`,
          [ctx.businessId, lineId, price.price, sold, ctx.userId, override]);
        // posted immediately so a second line for the same item sees the reduced balance
        await this.stock.post(c, ctx, { itemId: pack.item_id, batchId: a.batchId, locationId, qty: `-${a.qty}`, unitCost: pack.avg_cost, reason: 'SALE', refType: 'INVOICE', refId: id, refLineId: lineId, tripId: trip?.id ?? null });
      }
    }

    // GST is treated as included in the selling price (retail convention): tax = total - total/(1+rate)
    const t = (await c.query(
      `WITH s AS (SELECT COALESCE(SUM(line_total),0) AS sub, COALESCE(SUM(round(line_total - line_total/(1+gst_rate/100), 2)),0) AS tax FROM invoice_lines WHERE invoice_id=$1)
       UPDATE invoices SET subtotal=s.sub, tax_total=s.tax, grand_total=round(s.sub), round_off=round(s.sub)-s.sub FROM s WHERE id=$1 RETURNING grand_total::text`, [id])).rows[0];
    const grand = t.grand_total as string;

    const paid = i.payment?.amount ?? '0';
    if ((await c.query('SELECT $1::numeric > $2::numeric AS over', [paid, grand])).rows[0].over) throw new BadRequestException('Payment at sale cannot exceed the invoice total; record any extra as a separate payment');

    // credit limit: outstanding after this sale (and any payment taken now) must stay within the limit
    let exceeded = false;
    if (Number(customer.credit_limit) > 0) {
      const r = (await c.query(
        `SELECT COALESCE(SUM(debit - credit),0)::text AS bal, (COALESCE(SUM(debit - credit),0) + $2::numeric - $3::numeric) > $4::numeric AS over
         FROM party_ledger WHERE party_type='CUSTOMER' AND party_id=$1`, [customer.id, grand, paid, customer.credit_limit])).rows[0];
      if (r.over) {
        if (i.offline) exceeded = true;                                   // goods already handed over offline: record it, flag it, do not lose the sale
        else if (i.overrideCredit && hasPerm(ctx, 'credit.override')) { exceeded = true; await audit(c, ctx, 'CREDIT_OVERRIDE', 'invoices', id, null, { customer: customer.id, limit: customer.credit_limit, outstandingBefore: r.bal, invoice: grand }); }
        else throw new ConflictException({ message: `Credit limit exceeded (limit ₹${customer.credit_limit}, outstanding ₹${r.bal})`, code: 'CREDIT_LIMIT' });
      }
    }
    if (exceeded) await c.query('UPDATE invoices SET credit_limit_exceeded=true WHERE id=$1', [id]);

    if (Number(grand) > 0) await c.query(
      `INSERT INTO party_ledger (business_id,party_type,party_id,entry_date,debit,ref_type,ref_id,narration) VALUES ($1,'CUSTOMER',$2,$3::date,$4,'INVOICE',$5,$6)`,
      [ctx.businessId, customer.id, when.day, grand, id, `Invoice ${invoiceNo}`]);

    let paymentStatus = 'UNPAID';
    if (Number(paid) > 0) {
      await this.recordPayment(c, ctx, { customerId: customer.id, tripId: trip?.id, amount: paid, mode: i.payment!.mode, reference: i.payment!.reference, invoiceId: id, clientTxnId: null });
      paymentStatus = (await c.query('SELECT payment_status FROM invoices WHERE id=$1', [id])).rows[0].payment_status;
    } else if (Number(grand) === 0) { await c.query(`UPDATE invoices SET payment_status='PAID' WHERE id=$1`, [id]); paymentStatus = 'PAID'; }

    if (trip?.status === 'STARTED') await c.query(`UPDATE trips SET status='IN_PROGRESS' WHERE id=$1`, [trip.id]);
    await audit(c, ctx, 'POST', 'invoices', id, null, { invoiceNo, customer: customer.id, grand, trip: trip?.id, offline: !!i.offline, lines: i.lines.length });
    return { id, invoiceNo, grandTotal: grand, paymentStatus, creditLimitExceeded: exceeded };
  }

  async recordPayment(c: PoolClient, ctx: Ctx, p: { customerId: string; tripId?: string | null; amount: string; mode: string; reference?: string; invoiceId?: string; clientTxnId: string | null; series?: string; narration?: string }) {
    const id = randomUUID();
    const series = p.series ?? 'RCP';
    const receiptNo = (await c.query(`SELECT next_doc_no($1,$2,$2,biz_today())`, [ctx.businessId, series])).rows[0].next_doc_no;
    await c.query(
      `INSERT INTO customer_payments (id,business_id,receipt_no,client_txn_id,customer_id,trip_id,invoice_id,collected_by,amount,mode,reference) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, ctx.businessId, receiptNo, p.clientTxnId, p.customerId, p.tripId ?? null, p.invoiceId ?? null, ctx.userId, p.amount, p.mode, p.reference ?? null]);
    await c.query(
      `INSERT INTO party_ledger (business_id,party_type,party_id,entry_date,credit,ref_type,ref_id,narration) VALUES ($1,'CUSTOMER',$2,biz_today(),$3,'PAYMENT',$4,$5)`,
      [ctx.businessId, p.customerId, p.amount, id, p.narration ?? `Receipt ${receiptNo} (${p.mode})`]);
    const advance = (await c.query('SELECT allocate_payment($1,$2)::text AS adv', [id, p.invoiceId ?? null])).rows[0].adv as string;
    return { id, receiptNo, advance };
  }

  async collectPayment(c: PoolClient, ctx: Ctx, p: PaymentInput) {
    const dup = (await c.query('SELECT id, receipt_no FROM customer_payments WHERE client_txn_id=$1', [p.clientTxnId])).rows[0];
    if (dup) return { id: dup.id, receiptNo: dup.receipt_no, duplicate: true };
    const customer = (await c.query('SELECT id FROM customers WHERE id=$1 AND is_active FOR UPDATE', [p.customerId])).rows[0];
    if (!customer) throw new NotFoundException('Customer not found, inactive, or not on your trip');
    let tripId: string | null = null;
    if (ctx.role === 'DRIVER') {
      const trip = (await c.query('SELECT id,status FROM trips WHERE id=$1 AND driver_id=$2', [p.tripId, ctx.userId])).rows[0];
      if (!trip) throw new NotFoundException('Trip not found');
      if (!LIVE.includes(trip.status)) throw new ConflictException(`Trip is ${trip.status}`);
      tripId = trip.id;
    }
    const r = await this.recordPayment(c, ctx, { customerId: customer.id, tripId, amount: p.amount, mode: p.mode, reference: p.reference, clientTxnId: p.clientTxnId });
    await audit(c, ctx, 'POST', 'customer_payments', r.id, null, { customer: customer.id, amount: p.amount, mode: p.mode });
    return r;
  }

  async cancelInvoice(c: PoolClient, ctx: Ctx, id: string, reason: string) {
    const inv = (await c.query(`SELECT * FROM invoices WHERE id=$1 AND status='POSTED' FOR UPDATE`, [id])).rows[0];
    if (!inv) throw new BadRequestException('Invoice not found or already cancelled');
    if (Number(inv.paid_amount) > 0) throw new ConflictException('This invoice has payments against it. Cancel those payments first.');
    for (const m of (await c.query(`SELECT * FROM stock_movements WHERE ref_type='INVOICE' AND ref_id=$1 ORDER BY id`, [id])).rows) {
      await this.stock.post(c, ctx, { itemId: m.item_id, batchId: m.batch_id, locationId: m.location_id, qty: m.qty.replace('-', ''), unitCost: m.unit_cost, reason: 'SALE_RETURN', refType: 'INVOICE_CANCEL', refId: id, refLineId: m.ref_line_id, tripId: m.trip_id });
    }
    if (Number(inv.grand_total) > 0) await c.query(
      `INSERT INTO party_ledger (business_id,party_type,party_id,entry_date,credit,ref_type,ref_id,narration) VALUES ($1,'CUSTOMER',$2,biz_today(),$3,'INVOICE_CANCEL',$4,$5)`,
      [ctx.businessId, inv.customer_id, inv.grand_total, id, `Cancelled ${inv.invoice_no}: ${reason}`]);
    await c.query(`UPDATE invoices SET status='CANCELLED', cancel_reason=$2 WHERE id=$1`, [id, reason]);
    await c.query(`UPDATE price_overrides SET approval_status='REJECTED', decision_note='invoice cancelled', decided_at=now() WHERE approval_status='PENDING' AND invoice_line_id IN (SELECT id FROM invoice_lines WHERE invoice_id=$1)`, [id]);
    await audit(c, ctx, 'CANCEL', 'invoices', id, { status: 'POSTED' }, { status: 'CANCELLED', reason });
    return { id, status: 'CANCELLED' };
  }

  async cancelPayment(c: PoolClient, ctx: Ctx, id: string, reason: string) {
    const p = (await c.query(`UPDATE customer_payments SET status='CANCELLED', cancel_reason=$2 WHERE id=$1 AND status='POSTED' RETURNING *`, [id, reason])).rows[0];
    if (!p) throw new BadRequestException('Payment not found or already cancelled');
    await c.query('SELECT release_payment($1)', [id]);
    await c.query(
      `INSERT INTO party_ledger (business_id,party_type,party_id,entry_date,debit,ref_type,ref_id,narration) VALUES ($1,'CUSTOMER',$2,biz_today(),$3,'PAYMENT_CANCEL',$4,$5)`,
      [ctx.businessId, p.customer_id, p.amount, id, `Cancelled receipt ${p.receipt_no}: ${reason}`]);
    await audit(c, ctx, 'CANCEL', 'customer_payments', id, { status: 'POSTED' }, { status: 'CANCELLED', reason });
    return { id, status: 'CANCELLED' };
  }
}
