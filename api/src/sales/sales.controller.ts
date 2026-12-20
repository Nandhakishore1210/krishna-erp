import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Db, Ctx } from '../db/db.service';
import { Perm, Roles } from '../auth/guards';
import { ZodPipe, z, text, uuid, posQty, nonNegMoney, posMoney, isoDate } from '../common/zod';
import { audit } from '../common/audit';
import { SalesService } from './sales.service';

export const lineSchema = z.object({ packId: uuid, qty: posQty, soldPrice: nonNegMoney.optional() });
const paymentPart = z.object({ amount: posMoney, mode: z.enum(['CASH', 'UPI', 'BANK']), reference: z.string().max(80).optional() });
const invoiceSchema = z.object({
  customerId: uuid, locationId: uuid, tripId: uuid.optional(), clientTxnId: uuid.optional(), invoiceDate: z.string().datetime({ offset: true }).optional(),
  lines: z.array(lineSchema).min(1).max(60), payment: paymentPart.optional(), overrideCredit: z.boolean().optional(),
});
const paySchema = z.object({ customerId: uuid, amount: posMoney, mode: z.enum(['CASH', 'UPI', 'BANK']), reference: z.string().max(80).optional(), clientTxnId: uuid.optional() });
const reasonSchema = z.object({ reason: text(300) });
const decideSchema = z.object({ decision: z.enum(['APPROVED', 'REJECTED']), note: z.string().max(300).optional() });
const uid = (v?: string) => { if (v && !/^[0-9a-f-]{36}$/i.test(v)) throw new BadRequestException('Invalid id'); return v ?? null; };

export const CATALOG_SQL = `
  SELECT p.id AS pack_id, p.name AS pack_name, p.is_loose, p.conversion_qty::text, i.id AS item_id, i.name AS item_name, i.base_unit, i.gst_rate::text,
   (SELECT price::text FROM price_list_items x WHERE x.pack_id=p.id AND x.effective_from<=biz_today() AND (x.customer_type IS NULL OR x.customer_type='SHOP')
      ORDER BY (x.customer_type IS NOT NULL) DESC, x.effective_from DESC, x.created_at DESC LIMIT 1) AS price_shop,
   (SELECT price::text FROM price_list_items x WHERE x.pack_id=p.id AND x.effective_from<=biz_today() AND (x.customer_type IS NULL OR x.customer_type='INDIVIDUAL')
      ORDER BY (x.customer_type IS NOT NULL) DESC, x.effective_from DESC, x.created_at DESC LIMIT 1) AS price_individual
  FROM item_packs p JOIN items i ON i.id=p.item_id WHERE p.is_active AND i.is_active AND i.kind='FINISHED' ORDER BY i.name, p.conversion_qty`;

@Roles('ADMIN', 'MANAGER')
@Controller()
export class SalesController {
  constructor(private db: Db, private sales: SalesService) {}

  @Get('catalog') catalog(@Req() req: any) { return this.db.tx(req.ctx, async c => (await c.query(CATALOG_SQL)).rows); }

  @Perm('sales.bill') @Post('invoices')
  invoice(@Req() req: any, @Body(new ZodPipe(invoiceSchema)) b: z.infer<typeof invoiceSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, c => this.sales.postInvoice(c, ctx, { ...b, clientTxnId: b.clientTxnId ?? randomUUID() }));
  }
  @Get('invoices') list(@Req() req: any, @Query('customerId') customerId?: string, @Query('limit') limit = '100') {
    const lim = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 300);
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT i.id, i.invoice_no, i.invoice_date, i.status, i.payment_status, i.grand_total, i.paid_amount, i.credit_limit_exceeded, c.name AS customer, a.name AS area, u.name AS driver
       FROM invoices i JOIN customers c ON c.id=i.customer_id JOIN areas a ON a.id=i.area_id LEFT JOIN users u ON u.id=i.driver_id
       WHERE ($1::uuid IS NULL OR i.customer_id=$1) ORDER BY i.invoice_date DESC LIMIT $2`, [uid(customerId), lim])).rows);
  }
  @Get('invoices/:id') one(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(req.ctx, async c => {
      const inv = (await c.query(
        `SELECT i.*, c.name AS customer, c.phone AS customer_phone, c.address AS customer_address, a.name AS area, b.name AS business, b.gstin, b.address AS business_address, b.phone AS business_phone, b.email AS business_email, b.tagline AS business_tagline, b.product_line AS business_product_line, c.type AS customer_type
         FROM invoices i JOIN customers c ON c.id=i.customer_id JOIN areas a ON a.id=i.area_id JOIN businesses b ON b.id=i.business_id WHERE i.id=$1`, [id])).rows[0];
      if (!inv) throw new NotFoundException();
      inv.lines = (await c.query(
        `SELECT l.*, it.name AS item, p.name AS pack, it.hsn_code FROM invoice_lines l JOIN items it ON it.id=l.item_id JOIN item_packs p ON p.id=l.pack_id WHERE l.invoice_id=$1 ORDER BY it.name`, [id])).rows;
      inv.payments = (await c.query(`SELECT p.id, p.receipt_no, p.amount, p.mode, p.status, p.paid_at FROM customer_payments p WHERE p.customer_id=$1 AND p.invoice_id=$2`, [inv.customer_id, id])).rows;
      return inv;
    });
  }
  @Perm('sales.bill') @Post('invoices/:id/cancel')
  cancel(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) b: { reason: string }) {
    const ctx: Ctx = req.ctx; return this.db.tx(ctx, c => this.sales.cancelInvoice(c, ctx, id, b.reason));
  }

  @Perm('payments.collect') @Post('payments')
  pay(@Req() req: any, @Body(new ZodPipe(paySchema)) b: z.infer<typeof paySchema>) {
    const ctx: Ctx = req.ctx; return this.db.tx(ctx, c => this.sales.collectPayment(c, ctx, { ...b, clientTxnId: b.clientTxnId ?? randomUUID() }));
  }
  @Perm('payments.collect') @Post('payments/:id/cancel')
  cancelPay(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) b: { reason: string }) {
    const ctx: Ctx = req.ctx; return this.db.tx(ctx, c => this.sales.cancelPayment(c, ctx, id, b.reason));
  }
  @Get('payments') payments(@Req() req: any, @Query('customerId') customerId?: string) {
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT p.*, c.name AS customer FROM customer_payments p JOIN customers c ON c.id=p.customer_id WHERE ($1::uuid IS NULL OR p.customer_id=$1) ORDER BY p.created_at DESC LIMIT 200`, [uid(customerId)])).rows);
  }

  /** Outstanding never resets: it is the running sum of the customer ledger. */
  @Get('outstanding') outstanding(@Req() req: any, @Query('areaId') areaId?: string) {
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT o.customer_id, o.name, o.type, o.phone, a.name AS area, o.credit_limit, o.outstanding, o.last_payment_at, o.oldest_unpaid_at,
              CASE WHEN o.oldest_unpaid_at IS NULL THEN 0 ELSE (biz_today() - (o.oldest_unpaid_at AT TIME ZONE 'Asia/Kolkata')::date) END AS pending_days
       FROM v_customer_outstanding o JOIN areas a ON a.id=o.area_id WHERE o.outstanding <> 0 AND ($1::uuid IS NULL OR o.area_id=$1) ORDER BY o.outstanding DESC LIMIT 500`, [uid(areaId)])).rows);
  }

  @Get('price-overrides') overrides(@Req() req: any, @Query('status') status = 'PENDING') {
    if (!['PENDING', 'APPROVED', 'REJECTED', 'NOT_REQUIRED'].includes(status)) throw new BadRequestException('Invalid status');
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT po.*, i.invoice_no, it.name AS item, u.name AS changed_by_name, cu.name AS customer
       FROM price_overrides po JOIN invoice_lines l ON l.id=po.invoice_line_id JOIN invoices i ON i.id=l.invoice_id JOIN items it ON it.id=l.item_id
       JOIN customers cu ON cu.id=i.customer_id LEFT JOIN users u ON u.id=po.changed_by WHERE po.approval_status=$1 ORDER BY po.changed_at DESC LIMIT 200`, [status])).rows);
  }
  /** Posted invoices are immutable, so a rejection is recorded for follow-up (cancel / credit note), not applied silently. */
  @Perm('price.approve') @Post('price-overrides/:id/decide')
  decide(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(decideSchema)) b: z.infer<typeof decideSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const r = (await c.query(`UPDATE price_overrides SET approval_status=$2, decided_by=$3, decided_at=now(), decision_note=$4 WHERE id=$1 AND approval_status='PENDING' AND (changed_by IS DISTINCT FROM $3 OR $5 = 'ADMIN') RETURNING *`, [id, b.decision, ctx.userId, b.note ?? null, ctx.role])).rows[0];
      if (!r) throw new BadRequestException('Override not found, already decided, or you cannot approve your own change');
      await audit(c, ctx, `PRICE_${b.decision}`, 'price_overrides', id, { approval_status: 'PENDING' }, r);
      return r;
    });
  }
}
