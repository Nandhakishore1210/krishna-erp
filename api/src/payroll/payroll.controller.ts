import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Db, Ctx } from '../db/db.service';
import { Perm, Roles } from '../auth/guards';
import { ZodPipe, z, uuid, text, isoDate, nonNegMoney, posMoney } from '../common/zod';
import { audit } from '../common/audit';

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'YYYY-MM');
const phone = z.string().regex(/^\d{10}$/, '10 digit phone number');
const empBase = {
  name: text(80), phone: phone.nullable().optional(), designation: text(60).nullable().optional(), userId: uuid.nullable().optional(),
  payType: z.enum(['MONTHLY', 'DAILY']), monthlySalary: nonNegMoney.nullable().optional(), dailyRate: nonNegMoney.nullable().optional(),
  joinedOn: isoDate.nullable().optional(), leftOn: isoDate.nullable().optional(), notes: z.string().max(300).nullable().optional(),
};
const createEmp = z.object(empBase).strict();
const patchEmp = z.object({ ...empBase, isActive: z.boolean() }).partial().strict();
const attendanceSchema = z.object({ date: isoDate, entries: z.array(z.object({ employeeId: uuid, status: z.enum(['PRESENT', 'HALF_DAY', 'ABSENT', 'PAID_LEAVE']), note: z.string().max(120).optional(), wage: nonNegMoney.nullable().optional() }).strict()).min(1).max(200) }).strict();
const advanceSchema = z.object({ employeeId: uuid, advanceDate: isoDate, amount: posMoney, reason: z.string().max(200).optional() }).strict();
const genSchema = z.object({ month, unmarkedAs: z.enum(['PRESENT', 'ABSENT']).default('PRESENT'), employeeIds: z.array(uuid).max(200).optional() }).strict();
const adjustSchema = z.object({ advanceDeduction: nonNegMoney.optional(), otherDeduction: nonNegMoney.optional(), notes: z.string().max(300).optional() }).strict();
const paySchema = z.object({ paidOn: isoDate, mode: z.enum(['CASH', 'UPI', 'BANK']) }).strict();
const reasonSchema = z.object({ reason: text(200) }).strict();

const EMP_COLS = `e.id, e.name, e.phone, e.designation, e.user_id, e.pay_type, e.monthly_salary::text, e.daily_rate::text, e.joined_on::text, e.left_on::text, e.is_active, e.notes`;
/** Advances given minus advances already recovered through live (draft or paid) payslips. */
const OUTSTANDING = `(SELECT COALESCE(SUM(a.amount),0) FROM salary_advances a WHERE a.employee_id=e.id AND a.voided_at IS NULL)
                    - (SELECT COALESCE(SUM(p.advance_deduction),0) FROM payslips p WHERE p.employee_id=e.id AND p.status <> 'VOID')`;

async function today(c: PoolClient) { return (await c.query('SELECT biz_today()::text d')).rows[0].d as string; }
async function advanceBalance(c: PoolClient, employeeId: string, excludePayslip?: string) {
  return (await c.query(
    `SELECT ((SELECT COALESCE(SUM(amount),0) FROM salary_advances WHERE employee_id=$1 AND voided_at IS NULL)
           - (SELECT COALESCE(SUM(advance_deduction),0) FROM payslips WHERE employee_id=$1 AND status <> 'VOID' AND ($2::uuid IS NULL OR id <> $2)))::numeric(12,2)::text AS b`, [employeeId, excludePayslip ?? null])).rows[0].b as string;
}
function checkRate(b: { payType?: string; monthlySalary?: string | null; dailyRate?: string | null }) {
  if (b.payType === 'MONTHLY' && b.dailyRate) throw new BadRequestException('A monthly employee has a monthly salary, not a daily rate');
  if (b.payType === 'DAILY' && b.monthlySalary) throw new BadRequestException('A daily-wage employee has a daily rate, not a monthly salary');
}

/** Staff records, salary data and payroll are admin-only: they hold other people's pay. */
@Roles('ADMIN')
@Controller()
export class PayrollController {
  constructor(private db: Db) {}

  // ---- employees -------------------------------------------------------------------------------------------
  @Get('employees') employees(@Req() req: any, @Query('all') all?: string) {
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT ${EMP_COLS}, (${OUTSTANDING})::numeric(12,2)::text AS advance_balance FROM employees e WHERE ($1::boolean OR e.is_active) ORDER BY e.is_active DESC, e.name`, [all === 'true'])).rows);
  }
  @Post('employees') createEmployee(@Req() req: any, @Body(new ZodPipe(createEmp)) b: z.infer<typeof createEmp>) {
    checkRate(b); const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      if (b.userId && !(await c.query('SELECT 1 FROM users WHERE id=$1', [b.userId])).rowCount) throw new BadRequestException('Unknown user');
      try {
        const r = (await c.query(
          `INSERT INTO employees (business_id,name,phone,designation,user_id,pay_type,monthly_salary,daily_rate,joined_on,left_on,notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
          [ctx.businessId, b.name, b.phone ?? null, b.designation ?? null, b.userId ?? null, b.payType, b.monthlySalary ?? null, b.dailyRate ?? null, b.joinedOn ?? null, b.leftOn ?? null, b.notes ?? null])).rows[0];
        await audit(c, ctx, 'CREATE', 'employees', r.id, null, { name: b.name, payType: b.payType });   // pay amounts are deliberately not copied into the audit log
        return { id: r.id };
      } catch (e: any) { if (e.code === '23505') throw new ConflictException('An employee with that phone or login already exists'); throw e; }
    });
  }
  @Patch('employees/:id') updateEmployee(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(patchEmp)) b: z.infer<typeof patchEmp>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const cur = (await c.query('SELECT * FROM employees WHERE id=$1 FOR UPDATE', [id])).rows[0]; if (!cur) throw new NotFoundException();
      const m = { name: b.name ?? cur.name, phone: b.phone === undefined ? cur.phone : b.phone, designation: b.designation === undefined ? cur.designation : b.designation, user_id: b.userId === undefined ? cur.user_id : b.userId,
        pay_type: b.payType ?? cur.pay_type, monthly_salary: b.monthlySalary === undefined ? cur.monthly_salary : b.monthlySalary, daily_rate: b.dailyRate === undefined ? cur.daily_rate : b.dailyRate,
        joined_on: b.joinedOn === undefined ? cur.joined_on : b.joinedOn, left_on: b.leftOn === undefined ? cur.left_on : b.leftOn, is_active: b.isActive ?? cur.is_active, notes: b.notes === undefined ? cur.notes : b.notes };
      if (b.payType && b.payType !== cur.pay_type && b.payType === 'DAILY' && b.monthlySalary === undefined) m.monthly_salary = null;
      if (b.payType && b.payType !== cur.pay_type && b.payType === 'MONTHLY' && b.dailyRate === undefined) m.daily_rate = null;
      checkRate({ payType: m.pay_type, monthlySalary: m.monthly_salary, dailyRate: m.daily_rate });
      try {
        await c.query(`UPDATE employees SET name=$2,phone=$3,designation=$4,user_id=$5,pay_type=$6,monthly_salary=$7,daily_rate=$8,joined_on=$9,left_on=$10,is_active=$11,notes=$12 WHERE id=$1`,
          [id, m.name, m.phone, m.designation, m.user_id, m.pay_type, m.monthly_salary, m.daily_rate, m.joined_on, m.left_on, m.is_active, m.notes]);
      } catch (e: any) { if (e.code === '23505') throw new ConflictException('An employee with that phone or login already exists'); throw e; }
      await audit(c, ctx, 'UPDATE', 'employees', id, null, { fields: Object.keys(b) });
      return { id };
    });
  }

  // ---- attendance (managers with attendance.manage may mark; admin always) --------------------------------------
  @Roles('ADMIN', 'MANAGER') @Perm('attendance.manage') @Get('attendance')
  roster(@Req() req: any, @Query('date') date: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) throw new BadRequestException('date must be YYYY-MM-DD');
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT e.id AS employee_id, e.name, e.designation, e.pay_type, a.status, a.note, a.wage::text FROM employees e LEFT JOIN attendance a ON a.employee_id=e.id AND a.work_date=$1
       WHERE e.is_active AND (e.joined_on IS NULL OR e.joined_on <= $1::date) AND (e.left_on IS NULL OR e.left_on >= $1::date) ORDER BY e.name`, [date])).rows);   // no pay data here
  }
  @Roles('ADMIN', 'MANAGER') @Perm('attendance.manage') @Post('attendance')
  mark(@Req() req: any, @Body(new ZodPipe(attendanceSchema)) b: z.infer<typeof attendanceSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const t = await today(c);
      if (b.date > t) throw new BadRequestException('Cannot mark attendance for a future date');
      if (ctx.role !== 'ADMIN') {
        const back = (await c.query(`SELECT ($1::date - $2::date) AS d`, [t, b.date])).rows[0].d as number;
        if (back > 3) throw new ForbiddenException('Managers can only mark the last 3 days; ask the admin to correct older dates');
        const locked = (await c.query(`SELECT 1 FROM payslips WHERE status <> 'VOID' AND month=$1 LIMIT 1`, [b.date.slice(0, 7)])).rowCount;
        if (locked) throw new ForbiddenException('Payroll for that month is already generated');
      }
      const ids = [...new Set(b.entries.map(e => e.employeeId))];
      const daily = new Set((await c.query(`SELECT id FROM employees WHERE id = ANY($1::uuid[]) AND pay_type='DAILY'`, [ids])).rows.map((x: any) => x.id));   // an amount only makes sense for daily-wage staff
      const ok = (await c.query('SELECT id FROM employees WHERE id = ANY($1::uuid[]) AND is_active', [ids])).rowCount;
      if (ok !== ids.length) throw new BadRequestException('Unknown or inactive employee in the list');
      for (const e of b.entries)
        await c.query(`INSERT INTO attendance (business_id,employee_id,work_date,status,note,marked_by,wage) VALUES ($1,$2,$3,$4,$5,$6,$7)
                       ON CONFLICT (employee_id, work_date) DO UPDATE SET status=EXCLUDED.status, note=EXCLUDED.note, marked_by=EXCLUDED.marked_by, marked_at=now(), wage=EXCLUDED.wage`,
          [ctx.businessId, e.employeeId, b.date, e.status, e.note ?? null, ctx.userId, e.status === 'ABSENT' || !daily.has(e.employeeId) ? null : (e.wage ?? null)]);
      await audit(c, ctx, 'ATTENDANCE', 'attendance', null, null, { date: b.date, count: b.entries.length });
      return { date: b.date, marked: b.entries.length };
    });
  }

  // ---- advances ---------------------------------------------------------------------------------------------
  @Get('advances') advances(@Req() req: any, @Query('employeeId') employeeId?: string) {
    if (employeeId && !/^[0-9a-f-]{36}$/i.test(employeeId)) throw new BadRequestException('Invalid employeeId');
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT a.id, a.advance_date::text, a.amount::text, a.reason, a.voided_at, a.void_reason, e.name AS employee, e.id AS employee_id FROM salary_advances a JOIN employees e ON e.id=a.employee_id
       WHERE ($1::uuid IS NULL OR a.employee_id=$1) ORDER BY a.advance_date DESC, a.created_at DESC LIMIT 300`, [employeeId ?? null])).rows);
  }
  @Post('advances') advance(@Req() req: any, @Body(new ZodPipe(advanceSchema)) b: z.infer<typeof advanceSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      if (b.advanceDate > await today(c)) throw new BadRequestException('Advance date cannot be in the future');
      if (!(await c.query('SELECT 1 FROM employees WHERE id=$1 AND is_active', [b.employeeId])).rowCount) throw new NotFoundException('Employee not found');
      const r = (await c.query('INSERT INTO salary_advances (business_id,employee_id,advance_date,amount,reason,created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [ctx.businessId, b.employeeId, b.advanceDate, b.amount, b.reason ?? null, ctx.userId])).rows[0];
      await audit(c, ctx, 'ADVANCE', 'salary_advances', r.id, null, { employeeId: b.employeeId, amount: b.amount });
      return { id: r.id };
    });
  }
  @Post('advances/:id/void') voidAdvance(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) b: { reason: string }) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const a = (await c.query('SELECT id, employee_id, voided_at FROM salary_advances WHERE id=$1 FOR UPDATE', [id])).rows[0]; if (!a) throw new NotFoundException();
      if (a.voided_at) throw new ConflictException('Already voided');
      await c.query('UPDATE salary_advances SET voided_at=now(), voided_by=$2, void_reason=$3 WHERE id=$1', [id, ctx.userId, b.reason]);
      if (Number(await advanceBalance(c, a.employee_id)) < 0) throw new ConflictException('That advance has already been recovered through a payslip; void or adjust the payslip first');
      await audit(c, ctx, 'VOID', 'salary_advances', id, null, { reason: b.reason });
      return { id };
    });
  }

  // ---- payroll ----------------------------------------------------------------------------------------------
  @Get('payroll') list(@Req() req: any, @Query('month') m: string) {
    if (!month.safeParse(m).success) throw new BadRequestException('month must be YYYY-MM');
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT p.id, p.employee_id, e.name AS employee, e.designation, p.month, p.pay_type, p.rate::text, p.days_in_month, p.payable_days::text, p.unmarked_days, p.gross::text, p.advance_deduction::text, p.other_deduction::text,
              p.net::text, p.status, p.notes, p.paid_on::text, p.paid_mode, (${OUTSTANDING.replace(/e\.id/g, 'p.employee_id')})::numeric(12,2)::text AS advance_balance
       FROM payslips p JOIN employees e ON e.id=p.employee_id WHERE p.month=$1 AND p.status <> 'VOID' ORDER BY e.name`, [m])).rows);
  }

  /** Builds draft payslips from attendance. Re-running replaces earlier drafts (they are voided, not deleted); paid payslips are never touched. */
  @Post('payroll/generate') generate(@Req() req: any, @Body(new ZodPipe(genSchema)) b: z.infer<typeof genSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const t = await today(c);
      if (b.month > t.slice(0, 7)) throw new BadRequestException('Cannot run payroll for a future month');
      const first = `${b.month}-01`;
      const dim = (await c.query(`SELECT EXTRACT(day FROM ($1::date + interval '1 month - 1 day'))::int d`, [first])).rows[0].d as number;
      const last = `${b.month}-${String(dim).padStart(2, '0')}`;
      const emps = (await c.query(
        `SELECT id, name, pay_type, monthly_salary::text, daily_rate::text, GREATEST(COALESCE(joined_on, $1::date), $1::date)::text AS s, LEAST(COALESCE(left_on, $2::date), $2::date)::text AS e
         FROM employees WHERE is_active AND ($3::uuid[] IS NULL OR id = ANY($3)) ORDER BY name`, [first, last, b.employeeIds ?? null])).rows;
      const made: any[] = [], skipped: { name: string; why: string }[] = [];
      for (const e of emps) {
        const rate = e.pay_type === 'MONTHLY' ? e.monthly_salary : e.daily_rate;
        if (e.pay_type === 'MONTHLY' && (rate === null || rate === undefined)) { skipped.push({ name: e.name, why: `no ${e.pay_type === 'MONTHLY' ? 'monthly salary' : 'daily rate'} set` }); continue; }
        if (e.s > e.e) { skipped.push({ name: e.name, why: 'not employed in that month' }); continue; }
        const paid = (await c.query(`SELECT 1 FROM payslips WHERE employee_id=$1 AND month=$2 AND status='PAID'`, [e.id, b.month])).rowCount;
        if (paid) { skipped.push({ name: e.name, why: 'already paid' }); continue; }
        const st = (await c.query(
          `SELECT COALESCE(SUM(CASE status WHEN 'PRESENT' THEN 1 WHEN 'PAID_LEAVE' THEN 1 WHEN 'HALF_DAY' THEN 0.5 ELSE 0 END),0)::numeric AS payable, count(*)::int AS marked,
                  ($3::date - $2::date + 1) AS window
           FROM attendance WHERE employee_id=$1 AND work_date BETWEEN $2::date AND $3::date`, [e.id, e.s, e.e])).rows[0];
        const unmarked = Math.max(0, Number(st.window) - st.marked);
        const credit = e.pay_type === 'MONTHLY' && b.unmarkedAs === 'PRESENT' ? unmarked : 0;          // daily-wage staff are only paid for days marked present
        let rateStore = rate as string | null; let dailyGross: string | null = null;
        if (e.pay_type === 'DAILY') {       // each day is paid the amount entered with the attendance mark, or the standing daily rate when none was entered
          const w = (await c.query(
            `SELECT COALESCE(SUM(COALESCE(a.wage, $4::numeric * CASE a.status WHEN 'HALF_DAY' THEN 0.5 ELSE 1 END)),0)::numeric(12,2)::text AS gross,
                    count(*) FILTER (WHERE a.wage IS NULL AND $4::numeric IS NULL)::int AS missing, count(*)::int AS days
             FROM attendance a WHERE a.employee_id=$1 AND a.work_date BETWEEN $2::date AND $3::date AND a.status IN ('PRESENT','HALF_DAY','PAID_LEAVE')`, [e.id, e.s, e.e, rate ?? null])).rows[0];
          if (w.missing > 0) { skipped.push({ name: e.name, why: `${w.missing} day(s) have no amount: enter each day's wage in Attendance, or set a daily rate` }); continue; }
          dailyGross = w.gross; rateStore = Number(st.payable) > 0 ? (Number(w.gross) / Number(st.payable)).toFixed(2) : (rate ?? '0');
        }
        const row = e.pay_type === 'DAILY' ? { payable: st.payable, gross: dailyGross } : (await c.query(
          `SELECT ($1::numeric + $2::numeric) AS payable,
                  CASE WHEN $3='MONTHLY' THEN LEAST($4::numeric, round($4::numeric * ($1::numeric + $2::numeric) / $5::numeric, 2)) ELSE round($4::numeric * ($1::numeric + $2::numeric), 2) END AS gross`,
          [st.payable, credit, e.pay_type, rate, dim])).rows[0];
        await c.query(`UPDATE payslips SET status='VOID', voided_at=now(), voided_by=$3, void_reason='Regenerated' WHERE employee_id=$1 AND month=$2 AND status='DRAFT'`, [e.id, b.month, ctx.userId]);
        const p = (await c.query(
          `INSERT INTO payslips (business_id,employee_id,month,pay_type,rate,days_in_month,payable_days,unmarked_days,gross,net,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10) RETURNING id`,
          [ctx.businessId, e.id, b.month, e.pay_type, rateStore, dim, row.payable, unmarked, row.gross, ctx.userId])).rows[0];
        made.push({ id: p.id, employee: e.name, gross: row.gross, payableDays: row.payable, unmarkedDays: unmarked });
      }
      await audit(c, ctx, 'PAYROLL_GENERATE', 'payslips', null, null, { month: b.month, count: made.length, unmarkedAs: b.unmarkedAs });
      return { month: b.month, created: made, skipped };
    });
  }

  @Patch('payroll/:id') adjust(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(adjustSchema)) b: z.infer<typeof adjustSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const p = (await c.query('SELECT * FROM payslips WHERE id=$1 FOR UPDATE', [id])).rows[0]; if (!p) throw new NotFoundException();
      if (p.status !== 'DRAFT') throw new ConflictException('Only a draft payslip can be changed');
      const adv = b.advanceDeduction ?? p.advance_deduction, oth = b.otherDeduction ?? p.other_deduction;
      if (Number(adv) > Number(await advanceBalance(c, p.employee_id, id))) throw new BadRequestException('That is more than the advance still owed by this employee');
      const net = (await c.query('SELECT ($1::numeric - $2::numeric - $3::numeric)::numeric(12,2)::text n', [p.gross, adv, oth])).rows[0].n;
      if (Number(net) < 0) throw new BadRequestException('Deductions cannot exceed the gross pay');
      await c.query('UPDATE payslips SET advance_deduction=$2, other_deduction=$3, net=$4, notes=COALESCE($5, notes) WHERE id=$1', [id, adv, oth, net, b.notes ?? null]);
      await audit(c, ctx, 'PAYSLIP_ADJUST', 'payslips', id, null, { advance: adv, other: oth });
      return { id, net };
    });
  }
  @Post('payroll/:id/pay') pay(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(paySchema)) b: z.infer<typeof paySchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const p = (await c.query('SELECT * FROM payslips WHERE id=$1 FOR UPDATE', [id])).rows[0]; if (!p) throw new NotFoundException();
      if (p.status !== 'DRAFT') throw new ConflictException('Only a draft payslip can be paid');
      if (b.paidOn > await today(c)) throw new BadRequestException('Paid date cannot be in the future');
      await c.query(`UPDATE payslips SET status='PAID', paid_on=$2, paid_mode=$3, paid_by=$4 WHERE id=$1`, [id, b.paidOn, b.mode, ctx.userId]);
      await audit(c, ctx, 'PAYSLIP_PAY', 'payslips', id, { status: 'DRAFT' }, { status: 'PAID', mode: b.mode, paidOn: b.paidOn });
      return { id, status: 'PAID', net: p.net };
    });
  }
  @Post('payroll/:id/void') voidSlip(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) b: { reason: string }) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const p = (await c.query('SELECT status FROM payslips WHERE id=$1 FOR UPDATE', [id])).rows[0]; if (!p) throw new NotFoundException();
      if (p.status === 'VOID') throw new ConflictException('Already voided');
      await c.query(`UPDATE payslips SET status='VOID', voided_at=now(), voided_by=$2, void_reason=$3 WHERE id=$1`, [id, ctx.userId, b.reason]);
      await audit(c, ctx, 'PAYSLIP_VOID', 'payslips', id, { status: p.status }, { reason: b.reason });
      return { id, status: 'VOID' };
    });
  }
}
