import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { Db, Ctx } from '../db/db.service';
import { Roles } from '../auth/guards';
import { ZodPipe, z, uuid, posQty, posMoney } from '../common/zod';
import { SalesService } from '../sales/sales.service';
import { CATALOG_SQL } from '../sales/sales.controller';
import { toSafeError } from '../common/errors.filter';
import { audit } from '../common/audit';
import { ReturnsService } from '../returns/returns.service';
import { returnSchema } from '../returns/returns.controller';
import { expectedFor } from '../settlements/settlements.controller';

const sale = z.object({
  clientTxnId: uuid, provisionalNo: z.string().max(40).optional(), tripId: uuid, customerId: uuid, invoiceDate: z.string().datetime({ offset: true }).optional(),
  lines: z.array(z.object({ packId: uuid, qty: posQty }).strict()).min(1).max(60),
  payment: z.object({ amount: posMoney, mode: z.enum(['CASH', 'UPI', 'BANK']), reference: z.string().max(80).optional() }).optional(), offline: z.boolean().optional(),
}).strict();
const payment = z.object({ clientTxnId: uuid, tripId: uuid, customerId: uuid, amount: posMoney, mode: z.enum(['CASH', 'UPI', 'BANK']), reference: z.string().max(80).optional() }).strict();
const syncSchema = z.object({ sales: z.array(z.any()).max(200).default([]), payments: z.array(z.any()).max(200).default([]), returns: z.array(z.any()).max(100).default([]) });

@Roles('DRIVER')
@Controller('driver')
export class DriverController {
  constructor(private db: Db, private sales: SalesService, private returns: ReturnsService) {}

  /** Everything the app needs to work offline for today. All reads go through the driver's RLS scope. */
  @Get('today')
  today(@Req() req: any) {
    return this.db.tx(req.ctx, async c => {
      const trips = (await c.query(
        `SELECT t.id, t.trip_no, t.status, t.destination_text, t.instructions, t.vehicle_location_id,
          COALESCE((SELECT json_agg(json_build_object('id',a.id,'name',a.name) ORDER BY a.name) FROM trip_areas ta JOIN areas a ON a.id=ta.area_id WHERE ta.trip_id=t.id),'[]') AS areas
         FROM trips t WHERE t.trip_date = biz_today() AND t.status NOT IN ('CANCELLED') ORDER BY t.sequence`)).rows;
      const customers = (await c.query(
        `SELECT o.customer_id AS id, o.name, cu.name_ta, o.type, o.area_id, o.phone, o.credit_limit::text, o.outstanding::text FROM v_customer_outstanding o JOIN customers cu ON cu.id=o.customer_id ORDER BY o.name`)).rows;
      const stock = (await c.query(
        `SELECT b.location_id, b.item_id, i.name AS item, i.base_unit, b.batch_id, bt.batch_no, bt.expiry_date::text, b.qty::text
         FROM stock_balances b JOIN items i ON i.id=b.item_id LEFT JOIN batches bt ON bt.id=b.batch_id WHERE b.qty > 0 ORDER BY i.name, bt.expiry_date NULLS LAST`)).rows;
      const catalog = (await c.query(CATALOG_SQL)).rows;
      return { serverTime: new Date().toISOString(), trips, customers, stock, catalog };
    });
  }

  @Post('trips/:id/start')
  start(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const t = (await c.query(`UPDATE trips SET status='STARTED', started_at=now() WHERE id=$1 AND driver_id=$2 AND status='STOCK_LOADED' RETURNING id`, [id, ctx.userId])).rows[0];
      if (!t) throw new BadRequestException('Trip not found, or stock has not been loaded yet');
      await audit(c, ctx, 'TRIP_START', 'trips', id, null, null);
      return { id, status: 'STARTED' };
    });
  }

  /** Replays the offline queue. Each item is its own transaction, so one rejection never blocks the rest, and a retry of the
   *  whole batch is harmless (client_txn_id makes every item idempotent). */
  @Post('sync')
  async sync(@Req() req: any, @Body(new ZodPipe(syncSchema)) b: z.infer<typeof syncSchema>) {
    const ctx: Ctx = req.ctx; const results: any[] = [];
    const run = async (raw: any, schema: z.ZodTypeAny, fn: (c: any, v: any) => Promise<any>) => {
      const parsed = schema.safeParse(raw);
      const key = raw?.clientTxnId;
      if (!parsed.success) { results.push({ clientTxnId: key ?? null, status: 'REJECTED', error: 'Invalid data: ' + parsed.error.issues.map(i => i.path.join('.') + ' ' + i.message).join('; ') }); return; }
      try {
        const r = await this.db.tx(ctx, c => fn(c, parsed.data));
        results.push({ clientTxnId: key, status: r.duplicate ? 'DUPLICATE' : 'OK', ...r });
      } catch (e: any) {
        const s = toSafeError(e);
        results.push({ clientTxnId: key, status: 'REJECTED', error: s.internal ? 'Server error; it will be retried' : s.body.message, retry: s.internal });
      }
    };
    for (const s of b.sales) await run(s, sale, (c, v) => this.sales.postInvoice(c, ctx, v));
    for (const p of b.payments) await run(p, payment, (c, v) => this.sales.collectPayment(c, ctx, v));
    for (const r of b.returns) await run(r, returnSchema, (c, v) => this.returns.create(c, ctx, v));
    return { results };
  }

  /** What I collected today and whether it has been settled with the office. */
  @Get('summary')
  summary(@Req() req: any) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const today = (await c.query('SELECT biz_today()::text d')).rows[0].d;
      const exp = await expectedFor(c, ctx.userId, today);
      const st = (await c.query(`SELECT cash_handed::text, difference::text FROM driver_cash_settlements WHERE driver_id=$1 AND settle_date=$2 AND voided_at IS NULL`, [ctx.userId, today])).rows[0] ?? null;
      const sales = (await c.query(`SELECT COALESCE(SUM(grand_total),0)::numeric(14,2)::text AS total, count(*)::int AS invoices FROM invoices WHERE driver_id=$1 AND status='POSTED' AND (invoice_date AT TIME ZONE 'Asia/Kolkata')::date=$2::date`, [ctx.userId, today])).rows[0];
      return { date: today, sales, collected: exp, settlement: st };
    });
  }

  @Get('returns')
  myReturns(@Req() req: any) {
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT r.id, r.return_no, r.status, r.return_type, r.credit_amount::text, r.created_at, cu.name AS customer FROM returns r JOIN customers cu ON cu.id=r.customer_id ORDER BY r.created_at DESC LIMIT 100`)).rows);   // RLS: own returns
  }

  @Get('invoices')
  invoices(@Req() req: any) {
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT i.id, i.invoice_no, i.provisional_no, i.invoice_date, i.status, i.payment_status, i.grand_total, i.paid_amount, cu.name AS customer
       FROM invoices i JOIN customers cu ON cu.id=i.customer_id ORDER BY i.created_at DESC LIMIT 200`)).rows);   // RLS: own invoices, last 7 days
  }
  @Get('invoices/:id')
  invoice(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(req.ctx, async c => {
      const inv = (await c.query(
        `SELECT i.id, i.invoice_no, i.invoice_date, i.status, i.payment_status, i.subtotal, i.tax_total, i.round_off, i.grand_total, i.paid_amount, cu.name AS customer, cu.phone AS customer_phone, b.name AS business, b.gstin
         FROM invoices i JOIN customers cu ON cu.id=i.customer_id JOIN businesses b ON b.id=i.business_id WHERE i.id=$1`, [id])).rows[0];
      if (!inv) throw new NotFoundException();
      inv.lines = (await c.query(`SELECT l.id, it.name AS item, p.name AS pack, l.qty_entered, l.sold_price, l.line_total FROM invoice_lines l JOIN items it ON it.id=l.item_id JOIN item_packs p ON p.id=l.pack_id WHERE l.invoice_id=$1`, [id])).rows;
      return inv;
    });
  }
}
