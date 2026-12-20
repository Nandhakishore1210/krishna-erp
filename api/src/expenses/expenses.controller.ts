import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Db, Ctx } from '../db/db.service';
import { Perm, Roles, hasPerm } from '../auth/guards';
import { ZodPipe, z, uuid, text, isoDate, posMoney } from '../common/zod';
import { audit } from '../common/audit';

const DEFAULT_CATEGORIES = ['Fuel', 'Vehicle maintenance', 'Electricity', 'Water', 'Rent', 'Gas / fuel for factory', 'Machine repair & spares', 'Repairs & maintenance', 'Raw material (cash purchase)', 'Packaging & printing', 'Factory supplies', 'Loading / unloading labour', 'Transport & freight', 'Phone & internet', 'Licences & taxes', 'Food & tea', 'Miscellaneous'];
const expenseSchema = z.object({ clientTxnId: uuid.optional(), expenseDate: isoDate, categoryId: uuid, amount: posMoney, mode: z.enum(['CASH', 'UPI', 'BANK']), payee: z.string().max(80).optional(), note: z.string().max(200).optional(), tripId: uuid.optional(), vehicleId: uuid.optional(), paymentStatus: z.enum(['PAID', 'UNPAID']).default('PAID') }).strict();
const receiptSchema = z.object({ filename: text(120), mime: z.enum(['image/jpeg', 'image/png', 'application/pdf']), dataBase64: z.string().min(10).max(2_900_000) }).strict();
const decideSchema = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().max(200).optional() }).strict();
const reasonSchema = z.object({ reason: text(200) }).strict();
const range = (from?: string, to?: string) => {
  for (const d of [from, to]) if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new BadRequestException('from and to must be YYYY-MM-DD');
  if (from! > to!) throw new BadRequestException('from must not be after to');
  if ((Date.parse(to!) - Date.parse(from!)) / 864e5 > 400) throw new BadRequestException('Range is limited to 400 days');
  return [from!, to!] as const;
};

@Roles('ADMIN', 'MANAGER')
@Controller()
export class ExpensesController {
  constructor(private db: Db) {}

  @Perm('expenses.manage') @Get('expense-categories')
  categories(@Req() req: any) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      if (!(await c.query('SELECT 1 FROM expense_categories LIMIT 1')).rowCount)
        for (const n of DEFAULT_CATEGORIES) await c.query('INSERT INTO expense_categories (business_id,name) VALUES ($1,$2) ON CONFLICT DO NOTHING', [ctx.businessId, n]);
      return (await c.query('SELECT id, name, is_active FROM expense_categories ORDER BY name')).rows;
    });
  }
  @Perm('expenses.manage') @Post('expense-categories')
  addCategory(@Req() req: any, @Body(new ZodPipe(z.object({ name: text(60) }).strict())) b: { name: string }) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      try { const r = (await c.query('INSERT INTO expense_categories (business_id,name) VALUES ($1,$2) RETURNING id', [ctx.businessId, b.name])).rows[0]; await audit(c, ctx, 'CREATE', 'expense_categories', r.id, null, { name: b.name }); return { id: r.id }; }
      catch (e: any) { if (e.code === '23505') throw new ConflictException('That category already exists'); throw e; }
    });
  }

  @Perm('expenses.manage') @Get('expenses')
  list(@Req() req: any, @Query('from') from?: string, @Query('to') to?: string, @Query('categoryId') categoryId?: string, @Query('vehicleId') vehicleId?: string, @Query('status') status?: string) {
    const [f, t] = range(from, to);
    if (vehicleId && !/^[0-9a-f-]{36}$/i.test(vehicleId)) throw new BadRequestException('Invalid vehicleId');
    if (status && !['PENDING', 'APPROVED', 'REJECTED'].includes(status)) throw new BadRequestException('Invalid status');
    if (categoryId && !/^[0-9a-f-]{36}$/i.test(categoryId)) throw new BadRequestException('Invalid categoryId');
    return this.db.tx(req.ctx, async c => {
      const rows = (await c.query(
        `SELECT x.id, x.expense_date::text, k.name AS category, x.amount::text, x.mode, x.payee, x.note, u.name AS recorded_by, x.voided_at, x.void_reason, v.reg_no AS vehicle, x.approval_status, x.payment_status, x.decision_note, d.name AS decided_by, x.decided_at, (r.expense_id IS NOT NULL) AS has_receipt
         FROM expenses x JOIN expense_categories k ON k.id=x.category_id LEFT JOIN users u ON u.id=x.created_by LEFT JOIN vehicles v ON v.id=x.vehicle_id LEFT JOIN users d ON d.id=x.decided_by LEFT JOIN expense_receipts r ON r.expense_id=x.id
         WHERE x.expense_date BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR x.category_id=$3) AND ($4::uuid IS NULL OR x.vehicle_id=$4) AND ($5::text IS NULL OR x.approval_status=$5) ORDER BY x.expense_date DESC, x.created_at DESC LIMIT 500`, [f, t, categoryId ?? null, vehicleId ?? null, status ?? null])).rows;
      // total = approved money only; the status split shows what is still waiting or was turned down
      const f2 = [f, t, categoryId ?? null, vehicleId ?? null];
      const total = (await c.query(`SELECT COALESCE(SUM(amount),0)::numeric(14,2)::text t FROM expenses WHERE voided_at IS NULL AND approval_status='APPROVED' AND expense_date BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR category_id=$3) AND ($4::uuid IS NULL OR vehicle_id=$4)`, f2)).rows[0].t;
      const byStatus = (await c.query(`SELECT approval_status AS status, count(*)::int AS n, COALESCE(SUM(amount),0)::numeric(14,2)::text AS amount FROM expenses WHERE voided_at IS NULL AND expense_date BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR category_id=$3) AND ($4::uuid IS NULL OR vehicle_id=$4) GROUP BY approval_status`, f2)).rows;
      const byPayment = (await c.query(`SELECT payment_status AS status, COALESCE(SUM(amount),0)::numeric(14,2)::text AS amount FROM expenses WHERE voided_at IS NULL AND approval_status='APPROVED' AND expense_date BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR category_id=$3) AND ($4::uuid IS NULL OR vehicle_id=$4) GROUP BY payment_status`, f2)).rows;
      const byCategory = (await c.query(`SELECT k.name AS category, SUM(x.amount)::numeric(14,2)::text AS amount FROM expenses x JOIN expense_categories k ON k.id=x.category_id WHERE x.voided_at IS NULL AND x.approval_status='APPROVED' AND x.expense_date BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR x.category_id=$3) AND ($4::uuid IS NULL OR x.vehicle_id=$4) GROUP BY k.name ORDER BY SUM(x.amount) DESC`, f2)).rows;
      return { rows, total, byStatus, byPayment, byCategory };
    });
  }
  @Perm('expenses.manage') @Post('expenses')
  create(@Req() req: any, @Body(new ZodPipe(expenseSchema)) b: z.infer<typeof expenseSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const t = (await c.query('SELECT biz_today()::text d')).rows[0].d as string;
      if (b.expenseDate > t) throw new BadRequestException('Expense date cannot be in the future');
      if (ctx.role !== 'ADMIN' && (Date.parse(t) - Date.parse(b.expenseDate)) / 864e5 > 7) throw new ForbiddenException('Managers can record expenses up to 7 days back; ask the admin for older ones');
      if (!(await c.query('SELECT 1 FROM expense_categories WHERE id=$1 AND is_active', [b.categoryId])).rowCount) throw new BadRequestException('Unknown category');
      if (b.vehicleId && !(await c.query('SELECT 1 FROM vehicles WHERE id=$1', [b.vehicleId])).rowCount) throw new BadRequestException('Unknown vehicle');
      const txn = b.clientTxnId ?? randomUUID();
      const r = (await c.query(
        `INSERT INTO expenses (business_id,client_txn_id,expense_date,category_id,amount,mode,payee,note,trip_id,vehicle_id,created_by,payment_status,approval_status,decided_by,decided_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         ON CONFLICT (business_id, client_txn_id) DO NOTHING RETURNING id`, [ctx.businessId, txn, b.expenseDate, b.categoryId, b.amount, b.mode, b.payee ?? null, b.note ?? null, b.tripId ?? null, b.vehicleId ?? null, ctx.userId, b.paymentStatus, ctx.role === 'ADMIN' ? 'APPROVED' : 'PENDING', ctx.role === 'ADMIN' ? ctx.userId : null, ctx.role === 'ADMIN' ? new Date() : null])).rows[0];
      if (!r) return { id: (await c.query('SELECT id FROM expenses WHERE client_txn_id=$1', [txn])).rows[0].id, duplicate: true };
      await audit(c, ctx, 'CREATE', 'expenses', r.id, null, { amount: b.amount, category: b.categoryId, date: b.expenseDate });
      return { id: r.id, status: ctx.role === 'ADMIN' ? 'APPROVED' : 'PENDING' };
    });
  }

  /** The Admin (or a manager given expenses.approve) accepts or turns down a submitted expense. Nobody decides their own entry. */
  @Perm('expenses.approve') @Post('expenses/:id/decide')
  decide(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(decideSchema)) b: z.infer<typeof decideSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const x = (await c.query('SELECT created_by, approval_status, voided_at FROM expenses WHERE id=$1 FOR UPDATE', [id])).rows[0]; if (!x) throw new NotFoundException();
      if (x.voided_at) throw new ConflictException('This expense was voided');
      if (x.approval_status !== 'PENDING') throw new ConflictException(`Already ${x.approval_status.toLowerCase()}`);
      if (x.created_by === ctx.userId && ctx.role !== 'ADMIN') throw new ForbiddenException('You cannot approve your own expense');
      if (b.decision === 'REJECT' && !b.note?.trim()) throw new BadRequestException('Write the reason for rejecting');
      const st = b.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      await c.query('UPDATE expenses SET approval_status=$2, decided_by=$3, decided_at=now(), decision_note=$4 WHERE id=$1', [id, st, ctx.userId, b.note?.trim() ?? null]);
      await audit(c, ctx, st === 'APPROVED' ? 'EXPENSE_APPROVE' : 'EXPENSE_REJECT', 'expenses', id, { status: 'PENDING' }, { status: st, note: b.note ?? null });
      return { id, status: st };
    });
  }
  /** Mark an approved expense as paid once the money has gone out. */
  @Perm('expenses.manage') @Post('expenses/:id/paid')
  markPaid(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const r = (await c.query(`UPDATE expenses SET payment_status='PAID' WHERE id=$1 AND voided_at IS NULL AND approval_status<>'REJECTED' AND payment_status='UNPAID' RETURNING id`, [id])).rows[0];
      if (!r) throw new ConflictException('Expense not found, already paid, rejected or voided');
      await audit(c, ctx, 'EXPENSE_PAID', 'expenses', id, null, null); return { id, paymentStatus: 'PAID' };
    });
  }

  @Perm('expenses.manage') @Post('expenses/:id/receipt')
  addReceipt(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(receiptSchema)) b: z.infer<typeof receiptSchema>) {
    const ctx: Ctx = req.ctx; const data = Buffer.from(b.dataBase64, 'base64');
    if (!data.length || data.length > 2 * 1024 * 1024) throw new BadRequestException('Receipt must be under 2 MB');
    return this.db.tx(ctx, async c => {
      if (!(await c.query('SELECT 1 FROM expenses WHERE id=$1', [id])).rowCount) throw new NotFoundException();
      await c.query(`INSERT INTO expense_receipts (expense_id,business_id,filename,mime,data,uploaded_by) VALUES ($1,$2,$3,$4,$5,$6)
                     ON CONFLICT (expense_id) DO UPDATE SET filename=EXCLUDED.filename, mime=EXCLUDED.mime, data=EXCLUDED.data, uploaded_by=EXCLUDED.uploaded_by, uploaded_at=now()`, [id, ctx.businessId, b.filename, b.mime, data, ctx.userId]);
      await audit(c, ctx, 'EXPENSE_RECEIPT', 'expenses', id, null, { filename: b.filename, bytes: data.length }); return { id };
    });
  }
  @Perm('expenses.manage') @Get('expenses/:id/receipt')
  getReceipt(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(req.ctx, async c => {
      const r = (await c.query('SELECT filename, mime, encode(data,\'base64\') AS data_base64 FROM expense_receipts WHERE expense_id=$1', [id])).rows[0];
      if (!r) throw new NotFoundException('No receipt attached'); return r;
    });
  }
  @Perm('expenses.manage') @Post('expenses/:id/void')
  voidIt(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) b: { reason: string }) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const x = (await c.query('SELECT created_by, voided_at, created_at::date = biz_today() AS same_day FROM expenses WHERE id=$1 FOR UPDATE', [id])).rows[0]; if (!x) throw new NotFoundException();
      if (x.voided_at) throw new ConflictException('Already voided');
      if (ctx.role !== 'ADMIN' && !(x.created_by === ctx.userId && x.same_day)) throw new ForbiddenException('You can only void your own entries from today; ask the admin');
      await c.query('UPDATE expenses SET voided_at=now(), voided_by=$2, void_reason=$3 WHERE id=$1', [id, ctx.userId, b.reason]);
      await audit(c, ctx, 'VOID', 'expenses', id, null, { reason: b.reason });
      return { id };
    });
  }

  /** One call for the whole business position (spec section 3). Every number is computed from the ledgers; nothing is stored or typed in.
   *  The money-and-profit block is only returned to users who may see profit reports. */
  @Get('reports/dashboard')
  dashboard(@Req() req: any) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const one = async (sql: string, p: any[] = []) => (await c.query(sql, p)).rows[0];
      const all = async (sql: string, p: any[] = []) => (await c.query(sql, p)).rows;
      const d = (await one(`SELECT biz_today()::text AS today, (biz_today()-1)::text AS yesterday, (biz_today()-6)::text AS week, date_trunc('month', biz_today())::date::text AS month`));
      const IND = `(i.invoice_date AT TIME ZONE 'Asia/Kolkata')::date`;
      const sale = async (from: string, to: string) => (await one(`SELECT COALESCE(SUM(grand_total),0)::numeric(14,2)::text AS total, count(*)::int AS invoices FROM invoices i WHERE i.status='POSTED' AND ${IND} BETWEEN $1 AND $2`, [from, to]));
      const sales = {
        today: await sale(d.today, d.today), yesterday: await sale(d.yesterday, d.yesterday), week: await sale(d.week, d.today), month: await sale(d.month, d.today),
        allTime: await one(`SELECT COALESCE(SUM(grand_total),0)::numeric(14,2)::text AS total, count(*)::int AS invoices FROM invoices WHERE status='POSTED'`),
        monthCreditNotes: (await one(`SELECT COALESCE(SUM(amount),0)::numeric(14,2)::text v FROM customer_payments WHERE mode='CREDIT_NOTE' AND status='POSTED' AND (paid_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2`, [d.month, d.today])).v,
        monthDiscounts: (await one(`SELECT COALESCE(SUM(GREATEST(l.list_price - l.sold_price,0) * l.qty_entered),0)::numeric(14,2)::text v FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id WHERE i.status='POSTED' AND ${IND} BETWEEN $1 AND $2`, [d.month, d.today])).v,
        creditToday: (await one(`SELECT COALESCE(SUM(grand_total - paid_amount),0)::numeric(14,2)::text v FROM invoices i WHERE i.status='POSTED' AND ${IND} = $1`, [d.today])).v,
        collectedToday: await all(`SELECT mode, COALESCE(SUM(amount),0)::numeric(14,2)::text AS amount FROM customer_payments WHERE status='POSTED' AND mode IN ('CASH','UPI','BANK') AND (paid_at AT TIME ZONE 'Asia/Kolkata')::date = $1 GROUP BY mode`, [d.today]),
        collectedMonth: await all(`SELECT mode, COALESCE(SUM(amount),0)::numeric(14,2)::text AS amount FROM customer_payments WHERE status='POSTED' AND mode IN ('CASH','UPI','BANK') AND (paid_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2 GROUP BY mode`, [d.month, d.today]),
        pendingCustomers: (await one(`SELECT COALESCE(SUM(outstanding) FILTER (WHERE outstanding>0),0)::numeric(14,2)::text AS total, count(*) FILTER (WHERE outstanding>0)::int AS n FROM v_customer_outstanding`)),
      };
      const stockRows = await all(
        `SELECT l.name AS location, l.type::text AS location_type, ar.name AS area, i.id AS item_id, i.name AS item, i.kind::text AS kind, i.base_unit AS unit, i.min_stock::text AS min_stock, SUM(b.qty)::text AS qty
         FROM stock_balances b JOIN items i ON i.id=b.item_id JOIN locations l ON l.id=b.location_id LEFT JOIN areas ar ON ar.id=l.area_id WHERE b.qty > 0
         GROUP BY l.name, l.type, ar.name, i.id, i.name, i.kind, i.base_unit, i.min_stock ORDER BY i.name, l.name`);
      const production = {
        batches: await all(`SELECT i.name AS item, SUM(p.actual_output)::text AS output, SUM(p.wastage_qty)::text AS wastage, SUM(p.total_cost)::numeric(14,2)::text AS cost, count(*)::int AS n FROM production_batches p JOIN items i ON i.id=p.output_item_id WHERE p.status='POSTED' AND p.production_date=$1 GROUP BY i.name ORDER BY i.name`, [d.today]),
        consumed: await all(`SELECT i.name AS item, pc.kind, i.base_unit AS unit, SUM(pc.actual_qty)::text AS qty FROM production_consumption pc JOIN production_batches p ON p.id=pc.production_id JOIN items i ON i.id=pc.item_id WHERE p.status='POSTED' AND p.production_date=$1 GROUP BY i.name, pc.kind, i.base_unit ORDER BY pc.kind, i.name`, [d.today]),
        monthCost: (await one(`SELECT COALESCE(SUM(total_cost),0)::numeric(14,2)::text v FROM production_batches WHERE status='POSTED' AND production_date BETWEEN $1 AND $2`, [d.month, d.today])).v,
      };
      const outstanding = {
        overdue: await one(`SELECT count(*)::int AS n, COALESCE(SUM(outstanding),0)::numeric(14,2)::text AS amount FROM v_customer_outstanding WHERE outstanding>0 AND oldest_unpaid_at < now() - interval '30 days'`),
        longPending: await one(`SELECT count(*)::int AS n, COALESCE(SUM(outstanding),0)::numeric(14,2)::text AS amount FROM v_customer_outstanding WHERE outstanding>0 AND oldest_unpaid_at < now() - interval '60 days'`),
        vendors: (await one(`SELECT COALESCE(SUM(bal) FILTER (WHERE bal>0),0)::numeric(14,2)::text AS v FROM (SELECT SUM(credit-debit) AS bal FROM party_ledger WHERE party_type='VENDOR' GROUP BY party_id) x`)).v,
      };
      const drivers = {
        total: (await one(`SELECT count(*)::int n FROM users WHERE role='DRIVER'`)).n, active: (await one(`SELECT count(*)::int n FROM users WHERE role='DRIVER' AND is_active`)).n,
        trips: await all(`SELECT status::text AS status, count(*)::int AS n FROM trips WHERE trip_date=$1 GROUP BY status`, [d.today]),
        onTrip: (await one(`SELECT count(DISTINCT driver_id)::int n FROM trips WHERE trip_date=$1 AND status IN ('STARTED','IN_PROGRESS')`, [d.today])).n,
        pendingReconciliation: (await one(`SELECT count(DISTINCT t.id)::int n FROM trips t JOIN v_trip_reconciliation r ON r.trip_id=t.id WHERE t.status NOT IN ('COMPLETED','CANCELLED') AND t.trip_date <= $1 AND r.closing > 0`, [d.today])).n,
        today: await all(
          `SELECT u.name AS driver,
                  COALESCE((SELECT SUM(grand_total) FROM invoices i WHERE i.driver_id=u.id AND i.status='POSTED' AND ${IND}=$1),0)::numeric(14,2)::text AS sales,
                  COALESCE((SELECT SUM(amount) FROM customer_payments p WHERE p.collected_by=u.id AND p.status='POSTED' AND p.mode IN ('CASH','UPI','BANK') AND (p.paid_at AT TIME ZONE 'Asia/Kolkata')::date=$1),0)::numeric(14,2)::text AS collected,
                  (SELECT count(*)::int FROM trips t WHERE t.driver_id=u.id AND t.trip_date=$1 AND t.status<>'CANCELLED') AS trips
           FROM users u WHERE u.role='DRIVER' AND u.is_active ORDER BY u.name`, [d.today]),
      };
      const expensesToday = await all(`SELECT approval_status AS status, count(*)::int AS n, COALESCE(SUM(amount),0)::numeric(14,2)::text AS amount FROM expenses WHERE voided_at IS NULL AND expense_date=$1 GROUP BY approval_status`, [d.today]);
      const out: any = { asOf: d.today, expensesToday, month: d.month, sales, stockRows, production, outstanding, drivers };
      if (hasPerm(ctx, 'reports.view')) {
        const p: any = await this.pnl(req, d.month, d.today);
        out.financial = { ...p, manufacturingCost: production.monthCost };
      }
      return out;
    });
  }

  /** Profit & loss, accrual basis, from the posted ledgers. Revenue excludes GST; cost of goods is the weighted-average cost recorded on each stock movement. */
  @Perm('reports.view') @Get('reports/pnl')
  pnl(@Req() req: any, @Query('from') from?: string, @Query('to') to?: string) {
    const [f, t] = range(from, to);
    return this.db.tx(req.ctx, async c => {
      const q = async (sql: string) => (await c.query(sql, [f, t])).rows;
      const rev = (await q(`SELECT COALESCE(SUM(subtotal - tax_total),0)::numeric(14,2)::text v, count(*)::int n FROM invoices WHERE status='POSTED' AND (invoice_date AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2`))[0];
      const cn = (await q(`SELECT COALESCE(SUM(amount),0)::numeric(14,2)::text v FROM customer_payments WHERE mode='CREDIT_NOTE' AND status='POSTED' AND (paid_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2`))[0].v;
      const cogs = (await q(`SELECT COALESCE(-SUM(qty*COALESCE(unit_cost,0)),0)::numeric(14,2)::text v FROM stock_movements WHERE reason IN ('SALE','SALE_RETURN') AND (moved_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2`))[0].v;
      const loss = (await q(`SELECT COALESCE(-SUM(m.qty*COALESCE(m.unit_cost, bt.unit_cost, it.avg_cost, 0)),0)::numeric(14,2)::text v   -- write-offs often carry no cost: fall back to batch cost, then item average cost
                             FROM stock_movements m JOIN locations l ON l.id=m.location_id JOIN items it ON it.id=m.item_id LEFT JOIN batches bt ON bt.id=m.batch_id
                             WHERE m.reason IN ('DAMAGE','EXPIRY','WASTAGE') AND l.type NOT IN ('DAMAGED','EXPIRED','WASTAGE') AND (m.moved_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2`))[0].v;
      const exp = await q(`SELECT k.name AS category, SUM(x.amount)::numeric(14,2)::text AS amount FROM expenses x JOIN expense_categories k ON k.id=x.category_id WHERE x.voided_at IS NULL AND x.approval_status='APPROVED' AND x.expense_date BETWEEN $1 AND $2 GROUP BY k.name ORDER BY SUM(x.amount) DESC`);
      const sal = (await q(`SELECT COALESCE(SUM(gross),0)::numeric(14,2)::text v, COALESCE(string_agg(DISTINCT month, ',' ORDER BY month),'') AS months FROM payslips WHERE status <> 'VOID' AND (month || '-01')::date >= $1::date AND ((month || '-01')::date + interval '1 month - 1 day')::date <= $2::date`))[0];
      const sum = (await c.query(
        `SELECT ($1::numeric - $2::numeric)::numeric(14,2)::text AS net_revenue,
                ($1::numeric - $2::numeric - $3::numeric)::numeric(14,2)::text AS gross_profit,
                ($1::numeric - $2::numeric - $3::numeric - $4::numeric - $5::numeric - $6::numeric)::numeric(14,2)::text AS net_profit,
                (SELECT COALESCE(SUM(x::numeric),0) FROM unnest($7::text[]) x)::numeric(14,2)::text AS expenses_total`,
        [rev.v, cn, cogs, loss, sal.v, exp.reduce((a: number, r: any) => a + Number(r.amount), 0).toFixed(2), exp.map((r: any) => r.amount)])).rows[0];
      // net profit above subtracted the expense sum passed as $6; keep the same figure in the response
      return {
        from: f, to: t, basis: 'Accrual. Revenue is before GST (the GST inside each selling price is removed). Salaries are counted for whole months inside the range.',
        revenue: rev.v, invoices: rev.n, creditNotes: cn, netRevenue: sum.net_revenue, costOfGoodsSold: cogs, grossProfit: sum.gross_profit,
        stockLosses: loss, expensesByCategory: exp, expensesTotal: sum.expenses_total, salaries: sal.v, salaryMonths: sal.months ? sal.months.split(',') : [], netProfit: sum.net_profit,
      };
    });
  }
}
