import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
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
import { ConflictException } from '@nestjs/common';

export const DENOMS = [500, 200, 100, 50, 20, 10, 5, 2, 1] as const;   // live Indian notes and coins (no 2000 note)
const endTripSchema = z.object({ denominations: z.record(z.string(), z.number().int().min(0).max(100000)), notes: z.string().max(300).optional() }).strict();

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
  today(@Req() req: any, @Query('lite') lite?: string) {
    return this.db.tx(req.ctx, async c => {
      const trips = (await c.query(
        `SELECT t.id, t.trip_no, t.status, t.destination_text, t.instructions, t.vehicle_location_id,
          COALESCE((SELECT json_agg(json_build_object('id',a.id,'name',a.name,'order',ta.visit_order) ORDER BY ta.visit_order, a.name) FROM trip_areas ta JOIN areas a ON a.id=ta.area_id WHERE ta.trip_id=t.id),'[]') AS areas
         FROM trips t WHERE t.trip_date = biz_today() AND t.status NOT IN ('CANCELLED') ORDER BY t.sequence`)).rows;
      const customers = (await c.query(
        `SELECT o.customer_id AS id, o.name, cu.name_ta, o.type, o.area_id, o.phone, o.credit_limit::text, o.outstanding::text FROM v_customer_outstanding o JOIN customers cu ON cu.id=o.customer_id ORDER BY o.name`)).rows;
      const stock = (await c.query(
        `SELECT b.location_id, b.item_id, i.name AS item, i.base_unit, b.batch_id, bt.batch_no, bt.expiry_date::text, b.qty::text
         FROM stock_balances b JOIN items i ON i.id=b.item_id LEFT JOIN batches bt ON bt.id=b.batch_id WHERE b.qty > 0 ORDER BY i.name, bt.expiry_date NULLS LAST`)).rows;
      // shops this driver has already billed or collected from today, so the area screen can show progress
      const visited = (await c.query(
        `SELECT DISTINCT customer_id FROM (
           SELECT customer_id FROM invoices WHERE driver_id=$1 AND status='POSTED' AND (invoice_date AT TIME ZONE 'Asia/Kolkata')::date=biz_today()
           UNION ALL SELECT customer_id FROM customer_payments WHERE collected_by=$1 AND status='POSTED' AND (paid_at AT TIME ZONE 'Asia/Kolkata')::date=biz_today()) v`, [req.ctx.userId])).rows.map((r: any) => r.customer_id);
      // the price catalogue is large and changes rarely: a refresh after syncing (lite) leaves it out and the app keeps its copy
      const catalog = lite === '1' ? null : (await c.query(CATALOG_SQL)).rows;
      return { serverTime: new Date().toISOString(), trips, customers, stock, catalog, visited };
    });
  }

  @Get('profile')
  profile(@Req() req: any) {
    return this.db.tx(req.ctx, async c => (await c.query('SELECT name, phone FROM users WHERE id=$1', [req.ctx.userId])).rows[0] ?? {});
  }

  /** Opening, loaded, sold, returned, unloaded, lost and what should be on the vehicle, for one of my own trips. */
  @Get('trips/:id/stock')
  tripStock(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      if (!(await c.query('SELECT 1 FROM trips WHERE id=$1 AND driver_id=$2', [id, ctx.userId])).rowCount) throw new NotFoundException('Trip not found');
      return (await c.query('SELECT * FROM driver_trip_stock($1)', [id])).rows;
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
    return { results, serverTime: new Date().toISOString() };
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


  /** The day at a glance: every shop visited, what was billed, collected and is still pending; cash expected; the end-of-day count if done. */
  @Get('day-report')
  dayReport(@Req() req: any) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const today = (await c.query('SELECT biz_today()::text d')).rows[0].d;
      const shops = (await c.query(
        `WITH inv AS (SELECT customer_id, count(*)::int n, SUM(grand_total) billed FROM invoices WHERE driver_id=$1 AND status='POSTED' AND (invoice_date AT TIME ZONE 'Asia/Kolkata')::date=$2::date GROUP BY customer_id),
              pay AS (SELECT customer_id, COALESCE(SUM(amount) FILTER (WHERE mode='CASH'),0) cash, COALESCE(SUM(amount) FILTER (WHERE mode='UPI'),0) upi, COALESCE(SUM(amount) FILTER (WHERE mode='BANK'),0) bank, SUM(amount) total
                      FROM customer_payments WHERE collected_by=$1 AND status='POSTED' AND mode IN ('CASH','UPI','BANK') AND (paid_at AT TIME ZONE 'Asia/Kolkata')::date=$2::date GROUP BY customer_id)
         SELECT cu.id AS customer_id, cu.name, COALESCE(inv.n,0) AS invoices, COALESCE(inv.billed,0)::numeric(14,2)::text AS billed,
                COALESCE(pay.cash,0)::numeric(14,2)::text AS cash, COALESCE(pay.upi,0)::numeric(14,2)::text AS upi, COALESCE(pay.bank,0)::numeric(14,2)::text AS bank,
                COALESCE(pay.total,0)::numeric(14,2)::text AS collected, o.outstanding::numeric(14,2)::text AS pending
         FROM customers cu JOIN v_customer_outstanding o ON o.customer_id=cu.id LEFT JOIN inv ON inv.customer_id=cu.id LEFT JOIN pay ON pay.customer_id=cu.id
         WHERE inv.customer_id IS NOT NULL OR pay.customer_id IS NOT NULL ORDER BY cu.name`, [ctx.userId, today])).rows;
      const invoices = (await c.query(
        `SELECT i.invoice_no, i.provisional_no, cu.name AS customer, i.grand_total::text AS total, i.paid_amount::text AS paid, i.payment_status FROM invoices i JOIN customers cu ON cu.id=i.customer_id
         WHERE i.driver_id=$1 AND i.status='POSTED' AND (i.invoice_date AT TIME ZONE 'Asia/Kolkata')::date=$2::date ORDER BY i.invoice_date`, [ctx.userId, today])).rows;
      const exp = await expectedFor(c, ctx.userId, today);
      const returns = (await c.query(`SELECT count(*)::int n FROM returns WHERE created_by=$1 AND (created_at AT TIME ZONE 'Asia/Kolkata')::date=$2::date AND status<>'CANCELLED'`, [ctx.userId, today])).rows[0].n;
      const count = (await c.query(`SELECT counted_total::text, expected_cash::text, difference::text, denominations, notes FROM driver_cash_counts WHERE driver_id=$1 AND count_date=$2 AND voided_at IS NULL`, [ctx.userId, today])).rows[0] ?? null;
      const settlement = (await c.query(`SELECT cash_handed::text, difference::text FROM driver_cash_settlements WHERE driver_id=$1 AND settle_date=$2 AND voided_at IS NULL`, [ctx.userId, today])).rows[0] ?? null;
      const t = (await c.query(`SELECT COALESCE(SUM(billed::numeric),0)::text b, COALESCE(SUM(collected::numeric),0)::text c, COALESCE(SUM(pending::numeric),0)::text p FROM json_to_recordset($1::json) AS x(billed text, collected text, pending text)`, [JSON.stringify(shops)])).rows[0];
      return { date: today, shops, invoices, totals: { billed: t.b, collected: t.c, pendingAllShops: t.p, cash: exp.cash, upi: exp.upi, bank: exp.bank }, expectedCash: exp.cash, returns, count, settlement, denominations: DENOMS };
    });
  }

  /** End of trip: the driver counts the cash by note and coin. Saved for the manager to check against what is handed over. */
  @Post('end-trip')
  endTrip(@Req() req: any, @Body(new ZodPipe(endTripSchema)) b: z.infer<typeof endTripSchema>) {
    const ctx: Ctx = req.ctx;
    for (const k of Object.keys(b.denominations)) if (!(DENOMS as readonly number[]).includes(Number(k))) throw new BadRequestException(`₹${k} is not a note or coin in use`);
    const counted = DENOMS.reduce((a, d) => a + d * (b.denominations[String(d)] ?? 0), 0);
    return this.db.tx(ctx, async c => {
      const today = (await c.query('SELECT biz_today()::text d')).rows[0].d;
      const exp = await expectedFor(c, ctx.userId, today);
      const diff = Math.round((counted - Number(exp.cash)) * 100) / 100;
      if (diff !== 0 && !b.notes?.trim()) throw new BadRequestException('The count does not match the expected cash. Add a note explaining the shortage or excess.');
      const sales = (await c.query(`SELECT COALESCE(SUM(grand_total),0)::numeric(14,2)::text AS billed, COALESCE(SUM(grand_total - paid_amount),0)::numeric(14,2)::text AS credit FROM invoices WHERE driver_id=$1 AND status='POSTED' AND (invoice_date AT TIME ZONE 'Asia/Kolkata')::date=$2::date`, [ctx.userId, today])).rows[0];
      const trip = (await c.query(`SELECT id FROM trips WHERE driver_id=$1 AND trip_date=$2::date AND status NOT IN ('CANCELLED') ORDER BY sequence DESC LIMIT 1`, [ctx.userId, today])).rows[0];
      const clean: Record<string, number> = {}; for (const d of DENOMS) if (b.denominations[String(d)]) clean[String(d)] = b.denominations[String(d)];
      let row;
      try {
        row = (await c.query(
          `INSERT INTO driver_cash_counts (business_id,driver_id,count_date,trip_id,denominations,counted_total,expected_cash,expected_upi,difference,billed_today,credit_given,notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
          [ctx.businessId, ctx.userId, today, trip?.id ?? null, JSON.stringify(clean), counted.toFixed(2), exp.cash, exp.upi, diff.toFixed(2), sales.billed, sales.credit, b.notes?.trim() ?? null])).rows[0];
      } catch (e: any) { if (e.code === '23505') throw new ConflictException('You have already submitted today’s cash count. Ask the manager if it needs correcting.'); throw e; }
      await audit(c, ctx, 'CASH_COUNT', 'driver_cash_counts', row.id, null, { counted, expected: exp.cash, difference: diff, denominations: clean });
      return { id: row.id, counted: counted.toFixed(2), expectedCash: exp.cash, difference: diff.toFixed(2) };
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
