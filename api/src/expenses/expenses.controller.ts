import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Db, Ctx } from '../db/db.service';
import { Perm, Roles } from '../auth/guards';
import { ZodPipe, z, uuid, text, isoDate, posMoney } from '../common/zod';
import { audit } from '../common/audit';

const DEFAULT_CATEGORIES = ['Fuel', 'Vehicle maintenance', 'Electricity', 'Water', 'Rent', 'Gas / fuel for factory', 'Machine repair & spares', 'Repairs & maintenance', 'Raw material (cash purchase)', 'Packaging & printing', 'Factory supplies', 'Loading / unloading labour', 'Transport & freight', 'Phone & internet', 'Licences & taxes', 'Food & tea', 'Miscellaneous'];
const expenseSchema = z.object({ clientTxnId: uuid.optional(), expenseDate: isoDate, categoryId: uuid, amount: posMoney, mode: z.enum(['CASH', 'UPI', 'BANK']), payee: z.string().max(80).optional(), note: z.string().max(200).optional(), tripId: uuid.optional(), vehicleId: uuid.optional() }).strict();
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
  list(@Req() req: any, @Query('from') from?: string, @Query('to') to?: string, @Query('categoryId') categoryId?: string, @Query('vehicleId') vehicleId?: string) {
    const [f, t] = range(from, to);
    if (vehicleId && !/^[0-9a-f-]{36}$/i.test(vehicleId)) throw new BadRequestException('Invalid vehicleId');
    if (categoryId && !/^[0-9a-f-]{36}$/i.test(categoryId)) throw new BadRequestException('Invalid categoryId');
    return this.db.tx(req.ctx, async c => {
      const rows = (await c.query(
        `SELECT x.id, x.expense_date::text, k.name AS category, x.amount::text, x.mode, x.payee, x.note, u.name AS recorded_by, x.voided_at, x.void_reason, v.reg_no AS vehicle
         FROM expenses x JOIN expense_categories k ON k.id=x.category_id LEFT JOIN users u ON u.id=x.created_by LEFT JOIN vehicles v ON v.id=x.vehicle_id
         WHERE x.expense_date BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR x.category_id=$3) AND ($4::uuid IS NULL OR x.vehicle_id=$4) ORDER BY x.expense_date DESC, x.created_at DESC LIMIT 500`, [f, t, categoryId ?? null, vehicleId ?? null])).rows;
      const total = (await c.query(`SELECT COALESCE(SUM(amount),0)::numeric(14,2)::text t FROM expenses WHERE voided_at IS NULL AND expense_date BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR category_id=$3) AND ($4::uuid IS NULL OR vehicle_id=$4)`, [f, t, categoryId ?? null, vehicleId ?? null])).rows[0].t;
      return { rows, total };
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
        `INSERT INTO expenses (business_id,client_txn_id,expense_date,category_id,amount,mode,payee,note,trip_id,vehicle_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (business_id, client_txn_id) DO NOTHING RETURNING id`, [ctx.businessId, txn, b.expenseDate, b.categoryId, b.amount, b.mode, b.payee ?? null, b.note ?? null, b.tripId ?? null, b.vehicleId ?? null, ctx.userId])).rows[0];
      if (!r) return { id: (await c.query('SELECT id FROM expenses WHERE client_txn_id=$1', [txn])).rows[0].id, duplicate: true };
      await audit(c, ctx, 'CREATE', 'expenses', r.id, null, { amount: b.amount, category: b.categoryId, date: b.expenseDate });
      return { id: r.id };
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

  /** Profit & loss, accrual basis, from the posted ledgers. Revenue excludes GST; cost of goods is the weighted-average cost recorded on each stock movement. */
  @Perm('reports.view') @Get('reports/pnl')
  pnl(@Req() req: any, @Query('from') from?: string, @Query('to') to?: string) {
    const [f, t] = range(from, to);
    return this.db.tx(req.ctx, async c => {
      const q = async (sql: string) => (await c.query(sql, [f, t])).rows;
      const rev = (await q(`SELECT COALESCE(SUM(subtotal),0)::numeric(14,2)::text v, count(*)::int n FROM invoices WHERE status='POSTED' AND (invoice_date AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2`))[0];
      const cn = (await q(`SELECT COALESCE(SUM(amount),0)::numeric(14,2)::text v FROM customer_payments WHERE mode='CREDIT_NOTE' AND status='POSTED' AND (paid_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2`))[0].v;
      const cogs = (await q(`SELECT COALESCE(-SUM(qty*COALESCE(unit_cost,0)),0)::numeric(14,2)::text v FROM stock_movements WHERE reason IN ('SALE','SALE_RETURN') AND (moved_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2`))[0].v;
      const loss = (await q(`SELECT COALESCE(-SUM(m.qty*COALESCE(m.unit_cost, bt.unit_cost, it.avg_cost, 0)),0)::numeric(14,2)::text v   -- write-offs often carry no cost: fall back to batch cost, then item average cost
                             FROM stock_movements m JOIN locations l ON l.id=m.location_id JOIN items it ON it.id=m.item_id LEFT JOIN batches bt ON bt.id=m.batch_id
                             WHERE m.reason IN ('DAMAGE','EXPIRY','WASTAGE') AND l.type NOT IN ('DAMAGED','EXPIRED','WASTAGE') AND (m.moved_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2`))[0].v;
      const exp = await q(`SELECT k.name AS category, SUM(x.amount)::numeric(14,2)::text AS amount FROM expenses x JOIN expense_categories k ON k.id=x.category_id WHERE x.voided_at IS NULL AND x.expense_date BETWEEN $1 AND $2 GROUP BY k.name ORDER BY SUM(x.amount) DESC`);
      const sal = (await q(`SELECT COALESCE(SUM(gross),0)::numeric(14,2)::text v, COALESCE(string_agg(DISTINCT month, ',' ORDER BY month),'') AS months FROM payslips WHERE status <> 'VOID' AND (month || '-01')::date >= $1::date AND ((month || '-01')::date + interval '1 month - 1 day')::date <= $2::date`))[0];
      const sum = (await c.query(
        `SELECT ($1::numeric - $2::numeric)::numeric(14,2)::text AS net_revenue,
                ($1::numeric - $2::numeric - $3::numeric)::numeric(14,2)::text AS gross_profit,
                ($1::numeric - $2::numeric - $3::numeric - $4::numeric - $5::numeric - $6::numeric)::numeric(14,2)::text AS net_profit,
                (SELECT COALESCE(SUM(x::numeric),0) FROM unnest($7::text[]) x)::numeric(14,2)::text AS expenses_total`,
        [rev.v, cn, cogs, loss, sal.v, exp.reduce((a: number, r: any) => a + Number(r.amount), 0).toFixed(2), exp.map((r: any) => r.amount)])).rows[0];
      // net profit above subtracted the expense sum passed as $6; keep the same figure in the response
      return {
        from: f, to: t, basis: 'Accrual. Revenue is before GST. Salaries are counted for whole months inside the range.',
        revenue: rev.v, invoices: rev.n, creditNotes: cn, netRevenue: sum.net_revenue, costOfGoodsSold: cogs, grossProfit: sum.gross_profit,
        stockLosses: loss, expensesByCategory: exp, expensesTotal: sum.expenses_total, salaries: sal.v, salaryMonths: sal.months ? sal.months.split(',') : [], netProfit: sum.net_profit,
      };
    });
  }
}
