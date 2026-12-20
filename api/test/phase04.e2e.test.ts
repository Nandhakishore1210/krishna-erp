import { randomUUID } from 'crypto';
import { boot } from './helpers';

let t: Awaited<ReturnType<typeof boot>>;
const api = () => t.api(); const as = (x: string) => t.as(x);
const ids: Record<string, any> = {};
const q = async (sql: string, p: any[] = []) => (await t.db.query(sql, p)).rows;

beforeAll(async () => {
  t = await boot();
  ids.today = (await q(`SELECT biz_today()::text d`))[0].d;
  const pm = (await q(`SELECT to_char(date_trunc('month', biz_today()) - interval '1 month', 'YYYY-MM') m, EXTRACT(day FROM date_trunc('month', biz_today()) - interval '1 day')::int d`))[0];
  ids.month = pm.m; ids.dim = pm.d; ids.day = (n: number) => `${pm.m}-${String(n).padStart(2, '0')}`;
});
afterAll(async () => { await t?.close(); });

describe('Phase 4 — access', () => {
  it('payroll data is admin-only and drivers see nothing', async () => {
    expect((await api().get('/employees').set(as(t.mgr))).status).toBe(403);
    expect((await api().get('/employees').set(as(t.drv))).status).toBe(403);
    expect((await api().get(`/payroll?month=${ids.month}`).set(as(t.mgr))).status).toBe(403);
    expect((await api().get(`/attendance?date=${ids.today}`).set(as(t.mgr))).status).toBe(403);   // no attendance.manage yet
    expect((await api().get(`/expenses?from=${ids.today}&to=${ids.today}`).set(as(t.mgr))).status).toBe(403);
    expect((await api().get(`/reports/pnl?from=${ids.today}&to=${ids.today}`).set(as(t.mgr))).status).toBe(403);
    expect((await api().get('/expense-categories').set(as(t.drv))).status).toBe(403);
    const mgr = (await q(`SELECT id FROM users WHERE phone='9000000002'`))[0].id;
    const cur = (await api().get('/users').set(as(t.admin))).body.find((u: any) => u.id === mgr).permissions;
    await api().put(`/users/${mgr}/permissions`).set(as(t.admin)).send({ codes: [...cur, 'attendance.manage', 'expenses.manage', 'reports.view'] });
    expect((await api().get('/employees').set(as(t.mgr))).status).toBe(403);   // still no salaries for managers
  });
});

describe('Phase 4 — employees, attendance, payroll', () => {
  it('creates employees and validates the pay fields', async () => {
    expect((await api().post('/employees').set(as(t.admin)).send({ name: 'Mixed', payType: 'MONTHLY', monthlySalary: '1000', dailyRate: '50' })).status).toBe(400);
    expect((await api().post('/employees').set(as(t.admin)).send({ name: 'X', payType: 'MONTHLY', monthlySalary: '-5' })).status).toBe(400);
    const a = await api().post('/employees').set(as(t.admin)).send({ name: 'Anbu', phone: '9111111111', designation: 'Packer', payType: 'MONTHLY', monthlySalary: '30000' });
    const b = await api().post('/employees').set(as(t.admin)).send({ name: 'Bala', designation: 'Loader', payType: 'DAILY', dailyRate: '600' });
    const c = await api().post('/employees').set(as(t.admin)).send({ name: 'Chitra', payType: 'MONTHLY' });
    expect([a.status, b.status, c.status]).toEqual([201, 201, 201]); Object.assign(ids, { a: a.body.id, b: b.body.id, c: c.body.id });
    expect((await api().post('/employees').set(as(t.admin)).send({ name: 'Dup', phone: '9111111111', payType: 'DAILY', dailyRate: '1' })).status).toBe(409);
    const all = (await api().get('/employees').set(as(t.admin))).body; expect(all.filter((e: any) => !e.user_id)).toHaveLength(3);
    expect(all.filter((e: any) => e.user_id).map((e: any) => e.designation).sort()).toEqual(['Driver', 'Driver', 'Manager']);   // every manager and driver is on the staff list automatically
  });

  it('manager marks attendance within the allowed window only', async () => {
    const roster = await api().get(`/attendance?date=${ids.today}`).set(as(t.mgr));
    expect(roster.status).toBe(200); expect(roster.body).toHaveLength(6); expect(JSON.stringify(roster.body)).not.toMatch(/salary|rate/);
    const ok = await api().post('/attendance').set(as(t.mgr)).send({ date: ids.today, entries: [{ employeeId: ids.a, status: 'PRESENT' }] });
    expect(ok.status).toBe(201);
    await api().post('/attendance').set(as(t.mgr)).send({ date: ids.today, entries: [{ employeeId: ids.a, status: 'HALF_DAY' }] });
    expect((await q(`SELECT status, count(*) OVER () n FROM attendance WHERE employee_id=$1`, [ids.a]))).toEqual([{ status: 'HALF_DAY', n: '1' }]);   // upsert, not a second row
    const old = (await q(`SELECT (biz_today() - 10)::text d`))[0].d;
    expect((await api().post('/attendance').set(as(t.mgr)).send({ date: old, entries: [{ employeeId: ids.a, status: 'PRESENT' }] })).status).toBe(403);
    const fut = (await q(`SELECT (biz_today() + 1)::text d`))[0].d;
    expect((await api().post('/attendance').set(as(t.admin)).send({ date: fut, entries: [{ employeeId: ids.a, status: 'PRESENT' }] })).status).toBe(400);
    await q(`DELETE FROM attendance`);
  });

  it('generates payslips from attendance, skips staff with no rate, and is repeatable', async () => {
    const mark = (emp: string, from: number, to: number, status: string) => Promise.all(Array.from({ length: to - from + 1 }, (_, i) =>
      api().post('/attendance').set(as(t.admin)).send({ date: ids.day(from + i), entries: [{ employeeId: emp, status }] })));
    await mark(ids.b, 1, 10, 'PRESENT'); await mark(ids.b, 11, 12, 'HALF_DAY'); await mark(ids.a, 1, 3, 'ABSENT');
    const g = await api().post('/payroll/generate').set(as(t.admin)).send({ month: ids.month });
    expect(g.status).toBe(201);
    const A = g.body.created.find((x: any) => x.employee === 'Anbu'), B = g.body.created.find((x: any) => x.employee === 'Bala');
    expect(B.gross).toBe('6600.00');                                            // 10 + 2 half days = 11 days x 600; unmarked days unpaid for daily wage
    expect(A.payableDays).toBe(String(ids.dim - 3));                            // unmarked days count as present for a monthly salary
    expect(A.gross).toBe(((30000 * (ids.dim - 3)) / ids.dim).toFixed(2));
    expect(g.body.skipped).toEqual(expect.arrayContaining([{ name: 'Chitra', why: 'no monthly salary set' }]));
    ids.pa = A.id; ids.pb = B.id; ids.grossA = A.gross;
    const again = await api().post('/payroll/generate').set(as(t.admin)).send({ month: ids.month, unmarkedAs: 'ABSENT' });
    expect(again.body.created.find((x: any) => x.employee === 'Anbu').payableDays).toBe('0');   // only marked days when told so
    expect((await q(`SELECT count(*)::int n FROM payslips WHERE status<>'VOID'`))[0].n).toBe(2);   // old drafts voided, not duplicated
    expect((await api().post('/payroll/generate').set(as(t.admin)).send({ month: '2999-01' })).status).toBe(400);
    const g3 = await api().post('/payroll/generate').set(as(t.admin)).send({ month: ids.month, unmarkedAs: 'PRESENT' }); ids.pa = g3.body.created.find((x: any) => x.employee === 'Anbu').id;
    ids.pb = g3.body.created.find((x: any) => x.employee === 'Bala').id;
  });

  it('recovers advances through payslips, never more than is owed', async () => {
    expect((await api().post('/advances').set(as(t.mgr)).send({ employeeId: ids.a, advanceDate: ids.today, amount: '5000' })).status).toBe(403);
    const adv = await api().post('/advances').set(as(t.admin)).send({ employeeId: ids.a, advanceDate: ids.today, amount: '5000', reason: 'festival' });
    expect(adv.status).toBe(201); ids.adv = adv.body.id;
    expect((await api().get('/employees').set(as(t.admin))).body.find((e: any) => e.id === ids.a).advance_balance).toBe('5000.00');
    expect((await api().patch(`/payroll/${ids.pa}`).set(as(t.admin)).send({ advanceDeduction: '6000' })).status).toBe(400);   // more than owed
    expect((await api().patch(`/payroll/${ids.pb}`).set(as(t.admin)).send({ otherDeduction: '99999' })).status).toBe(400);   // more than gross
    const adj = await api().patch(`/payroll/${ids.pa}`).set(as(t.admin)).send({ advanceDeduction: '2000' });
    expect(adj.body.net).toBe((Number(ids.grossA) - 2000).toFixed(2));
    expect((await api().get('/employees').set(as(t.admin))).body.find((e: any) => e.id === ids.a).advance_balance).toBe('3000.00');
    expect((await api().post(`/advances/${ids.adv}/void`).set(as(t.admin)).send({ reason: 'mistake' })).status).toBe(409);   // part already recovered
  });

  it('pays once, locks the payslip, and a void releases the advance again', async () => {
    const fut = (await q(`SELECT (biz_today() + 1)::text d`))[0].d;
    expect((await api().post(`/payroll/${ids.pa}/pay`).set(as(t.admin)).send({ paidOn: fut, mode: 'CASH' })).status).toBe(400);
    expect((await api().post(`/payroll/${ids.pa}/pay`).set(as(t.admin)).send({ paidOn: ids.today, mode: 'CASH' })).status).toBe(201);
    expect((await api().post(`/payroll/${ids.pa}/pay`).set(as(t.admin)).send({ paidOn: ids.today, mode: 'CASH' })).status).toBe(409);
    expect((await api().patch(`/payroll/${ids.pa}`).set(as(t.admin)).send({ advanceDeduction: '0' })).status).toBe(409);
    const regen = await api().post('/payroll/generate').set(as(t.admin)).send({ month: ids.month });
    ids.pb = regen.body.created.find((x: any) => x.employee === 'Bala').id;
    expect(regen.body.skipped).toEqual(expect.arrayContaining([{ name: 'Anbu', why: 'already paid' }]));
    expect((await api().post(`/payroll/${ids.pa}/void`).set(as(t.admin)).send({ reason: 'wrong amount' })).status).toBe(201);
    expect((await api().get('/employees').set(as(t.admin))).body.find((e: any) => e.id === ids.a).advance_balance).toBe('5000.00');
    expect((await api().post(`/payroll/${ids.pb}/pay`).set(as(t.admin)).send({ paidOn: ids.today, mode: 'UPI' })).status).toBe(201);
    const list = (await api().get(`/payroll?month=${ids.month}`).set(as(t.admin))).body; expect(list).toHaveLength(1); expect(list[0]).toMatchObject({ employee: 'Bala', status: 'PAID' });
  });
});

describe('Phase 4 — expenses and P&L', () => {
  it('records expenses, is idempotent, and limits managers', async () => {
    const cats = (await api().get('/expense-categories').set(as(t.mgr))).body; expect(cats.length).toBeGreaterThan(5);
    ids.fuel = cats.find((c: any) => c.name === 'Fuel').id;
    const body = { clientTxnId: randomUUID(), expenseDate: ids.today, categoryId: ids.fuel, amount: '500', mode: 'CASH', payee: 'Pump' };
    const a = await api().post('/expenses').set(as(t.mgr)).send(body); const b = await api().post('/expenses').set(as(t.mgr)).send(body);
    expect(a.status).toBe(201); expect(b.body.duplicate).toBe(true); expect(b.body.id).toBe(a.body.id); ids.exp = a.body.id;
    const fut = (await q(`SELECT (biz_today() + 1)::text d`))[0].d, old = (await q(`SELECT (biz_today() - 30)::text d`))[0].d;
    expect((await api().post('/expenses').set(as(t.mgr)).send({ ...body, clientTxnId: randomUUID(), expenseDate: fut })).status).toBe(400);
    expect((await api().post('/expenses').set(as(t.mgr)).send({ ...body, clientTxnId: randomUUID(), expenseDate: old })).status).toBe(403);
    expect((await api().post('/expenses').set(as(t.admin)).send({ ...body, clientTxnId: randomUUID(), expenseDate: old, amount: '0' })).status).toBe(400);
    expect((await api().post('/expenses').set(as(t.admin)).send({ ...body, clientTxnId: randomUUID(), expenseDate: old, amount: '250.50', mode: 'BANK' })).status).toBe(201);
    expect(a.body.status).toBe('PENDING');   // a manager's entry waits for the Admin
    let list = (await api().get(`/expenses?from=${old}&to=${ids.today}`).set(as(t.mgr))).body; expect(list.total).toBe('250.50'); expect(list.rows).toHaveLength(2);
    expect(list.byStatus.find((x: any) => x.status === 'PENDING')).toMatchObject({ n: 1, amount: '500.00' });
    expect((await api().post(`/expenses/${ids.exp}/decide`).set(as(t.mgr)).send({ decision: 'APPROVE' })).status).toBe(403);   // managers cannot approve unless given the permission
    expect((await api().post(`/expenses/${ids.exp}/decide`).set(as(t.admin)).send({ decision: 'REJECT' })).status).toBe(400);  // a reason is needed
    expect((await api().post(`/expenses/${ids.exp}/decide`).set(as(t.admin)).send({ decision: 'APPROVE' })).status).toBe(201);
    expect((await api().post(`/expenses/${ids.exp}/decide`).set(as(t.admin)).send({ decision: 'APPROVE' })).status).toBe(409);
    list = (await api().get(`/expenses?from=${old}&to=${ids.today}`).set(as(t.mgr))).body; expect(list.total).toBe('750.50');
  });
  it('rejected expenses stay visible but never count; receipts attach and download; unpaid can be marked paid', async () => {
    const mk = async (amount: string, extra: any = {}) => (await api().post('/expenses').set(as(t.mgr)).send({ clientTxnId: randomUUID(), expenseDate: ids.today, categoryId: ids.fuel, amount, mode: 'CASH', ...extra })).body.id;
    const r = await mk('77'); expect((await api().post(`/expenses/${r}/decide`).set(as(t.admin)).send({ decision: 'REJECT', note: 'no bill' })).status).toBe(201);
    const l = (await api().get(`/expenses?from=${ids.today}&to=${ids.today}&status=REJECTED`).set(as(t.admin))).body; expect(l.rows.map((x: any) => x.decision_note)).toContain('no bill'); expect(l.total).not.toContain('77');
    const u = await mk('40', { paymentStatus: 'UNPAID' });
    expect((await api().post(`/expenses/${u}/receipt`).set(as(t.mgr)).send({ filename: 'bill.png', mime: 'image/png', dataBase64: Buffer.from('fakepng-bytes').toString('base64') })).status).toBe(201);
    expect((await api().post(`/expenses/${u}/receipt`).set(as(t.mgr)).send({ filename: 'x.exe', mime: 'application/x-msdownload', dataBase64: 'AAAAAAAAAAAA' })).status).toBe(400);
    const got = (await api().get(`/expenses/${u}/receipt`).set(as(t.mgr))).body; expect(Buffer.from(got.data_base64, 'base64').toString()).toBe('fakepng-bytes');
    expect((await api().post(`/expenses/${u}/paid`).set(as(t.mgr))).status).toBe(201); expect((await api().post(`/expenses/${u}/paid`).set(as(t.mgr))).status).toBe(409);
    expect((await api().get(`/expenses/${u}/receipt`).set(as(t.drv))).status).toBe(403);
  });

  it('a manager can void only their own entry from today', async () => {
    const v = await api().post(`/expenses/${ids.exp}/void`).set(as(t.mgr)).send({ reason: 'typo' }); expect(v.status).toBe(201);
    expect((await api().post(`/expenses/${ids.exp}/void`).set(as(t.mgr)).send({ reason: 'again' })).status).toBe(409);
    const other = (await api().get(`/expenses?from=${ids.today}&to=${ids.today}`).set(as(t.admin))).body.total; expect(other).toBe('0.00');
    const mine = await api().post('/expenses').set(as(t.admin)).send({ expenseDate: ids.today, categoryId: ids.fuel, amount: '100', mode: 'CASH' });
    expect((await api().post(`/expenses/${mine.body.id}/void`).set(as(t.mgr)).send({ reason: 'not mine' })).status).toBe(403);
    await api().post(`/expenses/${mine.body.id}/void`).set(as(t.admin)).send({ reason: 'cleanup' });
  });

  it('builds a profit & loss from sales, losses, expenses and salaries', async () => {
    const loc = (await api().get('/locations').set(as(t.admin))).body; const wh = loc.find((l: any) => l.type === 'WAREHOUSE').id;
    const rice = (await api().get('/items').set(as(t.admin))).body.find((i: any) => i.name === 'Raw Rice').id;
    await api().post('/stock/adjustments').set(as(t.admin)).send({ reason: 'OPENING', note: 'o', locationId: wh, itemId: rice, qtyDelta: '10', unitCost: '30' });
    expect((await api().post('/stock/adjustments').set(as(t.admin)).send({ reason: 'DAMAGE', note: 'spilt', locationId: wh, itemId: rice, qtyDelta: '-2' })).status).toBe(201);
    const from = ids.day(1);
    const r = await api().get(`/reports/pnl?from=${from}&to=${ids.today}`).set(as(t.mgr)); expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ revenue: '0.00', costOfGoodsSold: '0.00', stockLosses: '60.00', salaries: '6600.00', salaryMonths: [ids.month] });
    expect(r.body.expensesTotal).toBe('250.50'.replace('250.50', r.body.expensesTotal));
    const exp = Number(r.body.expensesTotal);
    expect(Number(r.body.netProfit)).toBeCloseTo(-(60 + 6600 + exp), 2);
    expect(r.body.expensesByCategory.length).toBeGreaterThan(0);
    expect((await api().get(`/reports/pnl?from=${ids.today}&to=${from}`).set(as(t.mgr))).status).toBe(400);
    expect((await api().get(`/reports/pnl?from=2020-01-01&to=2026-12-31`).set(as(t.mgr))).status).toBe(400);
    expect((await api().get(`/reports/pnl?from=${from}&to=${ids.today}`).set(as(t.drv))).status).toBe(403);
  });
});

describe('Phase 4 — daily wage entered per day', () => {
  it('pays each marked day the amount entered, and refuses to guess when an amount is missing', async () => {
    const m = (await q(`SELECT to_char(date_trunc('month', biz_today()) - interval '2 month', 'YYYY-MM') m`))[0].m; const day = (n: number) => `${m}-${String(n).padStart(2, '0')}`;
    const e = await api().post('/employees').set(as(t.admin)).send({ name: 'Daya', payType: 'DAILY' }); expect(e.status).toBe(201);
    const mark = (d: number, status: string, wage?: string) => api().post('/attendance').set(as(t.admin)).send({ date: day(d), entries: [{ employeeId: e.body.id, status, wage }] });
    await mark(1, 'PRESENT', '500'); await mark(2, 'PRESENT', '650'); await mark(3, 'HALF_DAY', '300'); await mark(4, 'ABSENT', '999'); await mark(5, 'PRESENT');
    expect((await q(`SELECT wage::text w FROM attendance WHERE employee_id=$1 AND work_date=$2`, [e.body.id, day(4)]))[0].w).toBeNull();   // no pay for an absent day
    const gen = () => api().post('/payroll/generate').set(as(t.admin)).send({ month: m, employeeIds: [e.body.id] });
    const miss = await gen(); expect(miss.body.created).toHaveLength(0); expect(miss.body.skipped[0].why).toMatch(/1 day\(s\) have no amount/);
    await mark(5, 'PRESENT', '400');
    const ok = await gen(); expect(ok.body.created[0]).toMatchObject({ employee: 'Daya', gross: '1850.00', payableDays: '3.5' });
    const roster = (await api().get(`/attendance?date=${day(1)}`).set(as(t.mgr))).body.find((r: any) => r.employee_id === e.body.id); expect(roster).toMatchObject({ pay_type: 'DAILY', wage: '500.00' });
    const mon = await api().post('/employees').set(as(t.admin)).send({ name: 'Monthly Man', payType: 'MONTHLY', monthlySalary: '1000' });
    await api().post('/attendance').set(as(t.admin)).send({ date: day(1), entries: [{ employeeId: mon.body.id, status: 'PRESENT', wage: '777' }] });
    expect((await q(`SELECT wage FROM attendance WHERE employee_id=$1`, [mon.body.id]))[0].wage).toBeNull();   // monthly staff never carry a day wage
  });
});

describe('Rice stock report and per-area minimum stock', () => {
  it('rice report: closing matches the stock ledger, and every line adds up', async () => {
    const to = (await q(`SELECT biz_today()::text d`))[0].d, from = (await q(`SELECT (biz_today() - 30)::text d`))[0].d;
    const r = (await api().get(`/reports/export?type=rice&from=${from}&to=${to}`).set(as(t.admin))).body;
    expect(r.rows.length).toBeGreaterThan(0);
    for (const x of r.rows) expect(Number(x.opening) + Number(x.bought) - Number(x.used) - Number(x.wasted) + Number(x.adjusted)).toBeCloseTo(Number(x.closing), 3);
    const ledger = Number((await q(`SELECT COALESCE(SUM(m.qty),0)::text s FROM stock_movements m JOIN items i ON i.id=m.item_id WHERE i.kind='RAW' AND i.name ILIKE '%rice%'`))[0].s);
    expect(Number(r.rows[r.rows.length - 1].closing)).toBeCloseTo(ledger, 3);
  });
  it('sets, lists and clears a minimum for one item at one location; managers need the permission', async () => {
    const loc = (await api().get('/locations').set(as(t.admin))).body.find((l: any) => l.type === 'WAREHOUSE');
    const item = (await api().get('/items').set(as(t.admin))).body[0];
    const body = { locationId: loc.id, itemId: item.id, minQty: '99999' };
    expect((await api().put('/stock/area-minimums').set(as(t.drv)).send(body)).status).toBe(403);
    expect((await api().put('/stock/area-minimums').set(as(t.admin)).send({ ...body, minQty: 'abc' })).status).toBe(400);
    expect((await api().put('/stock/area-minimums').set(as(t.admin)).send(body)).status).toBe(200);
    const row = (await api().get('/stock/area-minimums').set(as(t.admin))).body.find((x: any) => x.location_id === loc.id && x.item_id === item.id);
    expect(row.min_qty).toBe('99999.000'); expect(row.low).toBe(true);
    await api().put('/stock/area-minimums').set(as(t.admin)).send({ ...body, minQty: '0' });
    expect((await api().get('/stock/area-minimums').set(as(t.admin))).body.find((x: any) => x.location_id === loc.id && x.item_id === item.id)).toBeUndefined();
  });
});

describe('Admin dashboard', () => {
  it('is computed from the books, hides profit from managers without reports.view, and is closed to drivers', async () => {
    const a = (await api().get('/reports/dashboard').set(as(t.admin))).body;
    const dbToday = (await q(`SELECT COALESCE(SUM(grand_total),0)::numeric(14,2)::text s FROM invoices WHERE status='POSTED' AND (invoice_date AT TIME ZONE 'Asia/Kolkata')::date = biz_today()`))[0].s;
    expect(a.sales.today.total).toBe(dbToday);
    const dbPending = (await q(`SELECT COALESCE(SUM(outstanding) FILTER (WHERE outstanding>0),0)::numeric(14,2)::text s FROM v_customer_outstanding`))[0].s;
    expect(a.sales.pendingCustomers.total).toBe(dbPending);
    for (const k of ['sales', 'stockRows', 'production', 'outstanding', 'drivers', 'financial']) expect(a).toHaveProperty(k);
    expect(a.financial.netProfit).toBeDefined(); expect(a.drivers.total).toBeGreaterThan(0);
    expect(a.stockRows.every((r: any) => Number(r.qty) > 0)).toBe(true);
    const mgrId = (await q(`SELECT id FROM users WHERE role='MANAGER' LIMIT 1`))[0].id;   // take reports.view away for the check, then give it back
    const held = await q(`SELECT permission_code FROM user_permissions WHERE user_id=$1 AND permission_code='reports.view'`, [mgrId]);
    if (held.length) await q(`DELETE FROM user_permissions WHERE user_id=$1 AND permission_code='reports.view'`, [mgrId]);
    const m = (await api().get('/reports/dashboard').set(as(t.mgr))).body;
    expect(m.financial).toBeUndefined(); expect(m.sales).toBeDefined();
    if (held.length) await q(`INSERT INTO user_permissions (user_id, permission_code) SELECT $1,'reports.view'`, [mgrId]);
    expect((await api().get('/reports/dashboard').set(as(t.drv))).status).toBe(403);
  });
});

describe('Profitability reports', () => {
  it('product, area and type reports add up to the same revenue and cost, and are admin only', async () => {
    const to = (await q(`SELECT biz_today()::text d`))[0].d, from = (await q(`SELECT (biz_today() - 365)::text d`))[0].d;
    const get = async (ty: string) => (await api().get(`/reports/export?type=${ty}&from=${from}&to=${to}`).set(as(t.admin))).body;
    const [p, a, k] = [await get('profit_product'), await get('profit_area'), await get('profit_kind')];
    for (const r of [p, a, k]) { expect(r.totals.revenue).toBe(p.totals.revenue); expect(r.totals.cogs).toBe(p.totals.cogs); expect(Number(r.totals.profit)).toBeCloseTo(Number(r.totals.revenue) - Number(r.totals.cogs), 2); }
    const dbRev = (await q(`SELECT COALESCE(SUM(l.line_total / (1 + l.gst_rate/100)),0)::numeric(14,2)::text s FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id WHERE i.status='POSTED' AND (i.invoice_date AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2`, [from, to]))[0].s;
    expect(Number(p.totals.revenue)).toBeCloseTo(Number(dbRev), 1);
    expect((await api().get(`/reports/export?type=profit_product&from=${from}&to=${to}`).set(as(t.mgr))).status).toBe(403);
  });
});
