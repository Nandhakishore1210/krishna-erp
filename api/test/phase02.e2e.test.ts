import { Client } from 'pg';
import { randomUUID } from 'crypto';
import { boot } from './helpers';

let t: Awaited<ReturnType<typeof boot>>;
const api = () => t.api(); const as = (x: string) => t.as(x);
const ids: Record<string, any> = {};
const sale = (customerId: string, lines: any[], extra: any = {}) => ({ clientTxnId: randomUUID(), tripId: ids.trip, customerId, lines, ...extra });
const sync = (token: string, body: any) => api().post('/driver/sync').set(as(token)).send(body);
const bal = async (cust: string) => (await t.db.query(`SELECT COALESCE(SUM(debit-credit),0)::text b FROM party_ledger WHERE party_type='CUSTOMER' AND party_id=$1`, [cust])).rows[0].b;
const stockAt = async (loc: string, item: string) => (await t.db.query(`SELECT COALESCE(SUM(qty),0)::text q FROM stock_balances WHERE location_id=$1 AND item_id=$2`, [loc, item])).rows[0].q;

beforeAll(async () => {
  t = await boot();
  const loc = (await api().get('/locations').set(as(t.admin))).body;
  ids.wh = loc.find((l: any) => l.type === 'WAREHOUSE').id; ids.veh = loc.find((l: any) => l.type === 'VEHICLE' && l.name.includes('TN01AB1234')).id;
  const items = (await api().get('/items').set(as(t.admin))).body; const pack = (n: string, p: string) => items.find((i: any) => i.name === n).packs.find((x: any) => x.name === p).id;
  ids.batter = items.find((i: any) => i.name === 'Idli/Dosa Batter').id; ids.rice = items.find((i: any) => i.name === 'Rice Flour').id;
  ids.b1 = pack('Idli/Dosa Batter', '1 kg pack'); ids.r1 = pack('Rice Flour', '1 kg pack'); ids.rl = pack('Rice Flour', 'Loose (per kg)');
  const areas = (await api().get('/areas').set(as(t.admin))).body; ids.a1 = areas.find((a: any) => a.name === 'Area 1').id; ids.a2 = areas.find((a: any) => a.name === 'Area 2').id;
  const cust = (await api().get('/customers').set(as(t.admin))).body;
  ids.shops1 = cust.filter((c: any) => c.area_id === ids.a1 && c.type === 'SHOP'); ids.shop2 = cust.find((c: any) => c.area_id === ids.a2);
  ids.driver = (await t.db.query(`SELECT id FROM users WHERE phone='9000000003'`)).rows[0].id;
  ids.today = (await t.db.query(`SELECT biz_today()::text d`)).rows[0].d;
  const open = (body: any) => api().post('/stock/adjustments').set(as(t.admin)).send({ reason: 'OPENING', note: 'opening', locationId: ids.wh, ...body });
  await open({ itemId: ids.rice, qtyDelta: '200', unitCost: '30' });
  await open({ itemId: ids.batter, qtyDelta: '10', batchNo: 'BT-OLD', expiryDate: '2099-01-01' });
  await open({ itemId: ids.batter, qtyDelta: '10', batchNo: 'BT-NEW', expiryDate: '2099-06-01' });
});
afterAll(async () => { await t?.close(); });

describe('customers', () => {
  it('only holders of credit.override may set credit limits; duplicate phones rejected; area moves keep history', async () => {
    const body = { type: 'SHOP', name: 'Limit Shop', phone: '9811111111', areaId: ids.a1, creditLimit: '200' };
    expect((await api().post('/customers').set(as(t.mgr)).send(body)).status).toBe(400);
    const ok = await api().post('/customers').set(as(t.admin)).send(body); expect(ok.status).toBe(201); ids.limited = ok.body.id;
    expect((await api().post('/customers').set(as(t.mgr)).send({ ...body, creditLimit: undefined })).status).toBe(409);
    const mv = await api().post(`/customers/${ok.body.id}/move`).set(as(t.mgr)).send({ areaId: ids.a2 }); expect(mv.status).toBe(201);
    expect((await t.db.query('SELECT count(*)::int n FROM customer_area_history WHERE customer_id=$1', [ok.body.id])).rows[0].n).toBe(1);
    await api().post(`/customers/${ok.body.id}/move`).set(as(t.mgr)).send({ areaId: ids.a1 });
  });
});

describe('trips and driver sales', () => {
  it('plans a trip and loads stock oldest-expiry first', async () => {
    const tr = await api().post('/trips').set(as(t.mgr)).send({ driverId: ids.driver, tripDate: ids.today, vehicleLocationId: ids.veh, sourceLocationId: ids.wh, areaIds: [ids.a1] });
    expect(tr.status).toBe(201); ids.trip = tr.body.id;
    expect((await api().post(`/trips/${ids.trip}/load`).set(as(t.mgr)).send({ lines: [{ itemId: ids.batter, qty: '9999' }] })).status).toBe(409);
    const ld = await api().post(`/trips/${ids.trip}/load`).set(as(t.mgr)).send({ lines: [{ itemId: ids.batter, qty: '12' }, { itemId: ids.rice, qty: '50' }] });
    expect(ld.status).toBe(201);
    const b = ld.body.loaded.filter((x: any) => x.item === 'Idli/Dosa Batter'); expect(b.map((x: any) => x.qty)).toEqual(['10.000', '2.000']);
    expect((await api().get(`/trips/${ids.trip}`).set(as(t.mgr))).body.status).toBe('STOCK_LOADED');
  });
  it('driver gets areas in the manager order, visited shops, and a light refresh without the price list', async () => {
    const d = (await api().get('/driver/today').set(as(t.drv))).body;
    expect(d.trips[0].areas[0]).toMatchObject({ id: ids.a1, order: 1 }); expect(Array.isArray(d.visited)).toBe(true); expect(d.catalog.length).toBeGreaterThan(0);
    const lite = (await api().get('/driver/today?lite=1').set(as(t.drv))).body;
    expect(lite.catalog).toBeNull(); expect(lite.stock.length).toBe(d.stock.length);
    const two = await api().post('/trips').set(as(t.mgr)).send({ driverId: ids.driver, tripDate: '2030-01-01', vehicleLocationId: ids.veh, sourceLocationId: ids.wh, areaIds: [ids.a2, ids.a1] });
    expect((await api().get('/trips?date=2030-01-01').set(as(t.mgr))).body.find((x: any) => x.id === two.body.id).areas).toEqual(['Area 2', 'Area 1']);
  });
  it('driver sees only today\'s trip areas\' customers and no office endpoints', async () => {
    const d = (await api().get('/driver/today').set(as(t.drv))).body;
    expect(d.trips).toHaveLength(1); expect(d.customers.length).toBeGreaterThan(0);
    expect(d.customers.every((c: any) => c.area_id === ids.a1)).toBe(true);
    expect(d.customers.find((c: any) => c.id === ids.shop2.id)).toBeUndefined();
    expect(d.catalog[0].price_shop).toBeDefined(); expect(JSON.stringify(d)).not.toMatch(/min_price|avg_cost/);
    for (const p of ['/items', '/customers', '/purchases', '/vendors', '/outstanding', '/stock/on-hand', '/trips']) expect((await api().get(p).set(as(t.drv))).status).toBe(403);
    expect((await api().get('/driver/today').set(as(t.mgr))).status).toBe(403);
  });
  it('cannot sell before the trip is started', async () => {
    const r = await sync(t.drv, { sales: [sale(ids.shops1[0].id, [{ packId: ids.b1, qty: 1 }])] });
    expect(r.body.results[0].status).toBe('REJECTED'); expect(r.body.results[0].error).toMatch(/LOADED|start/i);
    expect((await api().post(`/driver/trips/${ids.trip}/start`).set(as(t.drv2))).status).toBe(400);   // another driver cannot start it
    expect((await api().post(`/driver/trips/${ids.trip}/start`).set(as(t.drv))).status).toBe(201);
  });
  it('posts a sale: loose + packs, stock out FIFO, ledger debit, part payment, correct totals', async () => {
    const c = ids.shops1[0].id; const txn = randomUUID(); ids.txn1 = txn; ids.c1 = c;
    const r = await sync(t.drv, { sales: [sale(c, [{ packId: ids.b1, qty: 3 }, { packId: ids.rl, qty: '2.5' }], { clientTxnId: txn, provisionalNo: 'P-1', payment: { amount: '100', mode: 'CASH' } })] });
    const x = r.body.results[0]; expect(x.status).toBe('OK'); expect(x.grandTotal).toBe('285.00'); expect(x.paymentStatus).toBe('PARTIAL'); expect(x.invoiceNo).toMatch(/^INV-\d{4}-000001$/);
    ids.inv1 = x.id;
    expect(await bal(c)).toBe('185.00');
    expect(await stockAt(ids.veh, ids.rice)).toBe('47.500');
    const lines = (await t.db.query('SELECT qty_entered::text, qty_base::text, unit_cost::text FROM invoice_lines WHERE invoice_id=$1 ORDER BY qty_base', [ids.inv1])).rows;
    expect(lines.map((l: any) => l.qty_base)).toEqual(['2.500', '3.000']); expect(Number(lines[0].unit_cost)).toBe(30);   // COGS captured
    const oldBatch = (await t.db.query(`SELECT qty::text FROM stock_balances b JOIN batches x ON x.id=b.batch_id WHERE b.location_id=$1 AND x.batch_no='BT-OLD'`, [ids.veh])).rows[0].qty;
    expect(oldBatch).toBe('7.000');
    expect((await api().get(`/trips/${ids.trip}`).set(as(t.mgr))).body.status).toBe('IN_PROGRESS');
  });
  it('retrying the same sale is idempotent (sync replay and parallel duplicates)', async () => {
    const c = ids.c1;
    const again = await sync(t.drv, { sales: [sale(c, [{ packId: ids.b1, qty: 3 }], { clientTxnId: ids.txn1 })] });
    expect(again.body.results[0].status).toBe('DUPLICATE'); expect(await bal(c)).toBe('185.00');
    const txn = randomUUID(); const rs = await Promise.all(Array.from({ length: 5 }, () => sync(t.drv, { sales: [sale(ids.shops1[1].id, [{ packId: ids.r1, qty: 1 }], { clientTxnId: txn })] })));
    expect(rs.map(r => r.body.results[0].status).filter(s => s === 'OK')).toHaveLength(1);
    expect((await t.db.query('SELECT count(*)::int n FROM invoices WHERE client_txn_id=$1', [txn])).rows[0].n).toBe(1);
  });
  it('splits a sale across batches oldest first', async () => {
    const r = await sync(t.drv, { sales: [sale(ids.shops1[2].id, [{ packId: ids.b1, qty: 9 }])] });
    expect(r.body.results[0].status).toBe('OK');
    const ls = (await t.db.query(`SELECT x.batch_no, l.qty_base::text FROM invoice_lines l JOIN batches x ON x.id=l.batch_id WHERE l.invoice_id=$1 ORDER BY x.batch_no`, [r.body.results[0].id])).rows;
    expect(ls).toEqual([{ batch_no: 'BT-NEW', qty_base: '2.000' }, { batch_no: 'BT-OLD', qty_base: '7.000' }]);
  });
  it('rejects wrong-area customer, driver price changes, loose-not-allowed and oversell; nothing is half-posted', async () => {
    const snap = async () => JSON.stringify([(await t.db.query('SELECT count(*) FROM invoices')).rows[0], (await t.db.query('SELECT count(*) FROM stock_movements')).rows[0], (await t.db.query('SELECT count(*) FROM party_ledger')).rows[0]]);
    const before = await snap();
    const wrongArea = await sync(t.drv, { sales: [sale(ids.shop2.id, [{ packId: ids.r1, qty: 1 }])] });
    const price = await sync(t.drv, { sales: [sale(ids.c1, [{ packId: ids.r1, qty: 1, soldPrice: '1' }])] });
    const loose = await sync(t.drv, { sales: [sale(ids.c1, [{ packId: ids.rl, qty: '0.5' }, { packId: ids.b1, qty: '1.5' }])] });
    const oversell = await sync(t.drv, { sales: [sale(ids.c1, [{ packId: ids.r1, qty: 10 }, { packId: ids.rl, qty: '500' }])] });
    for (const r of [wrongArea, price, loose, oversell]) expect(r.body.results[0].status).toBe('REJECTED');
    expect(loose.body.results[0].error).toMatch(/whole packs/); expect(oversell.body.results[0].error).toMatch(/Insufficient stock/);
    expect(await snap()).toBe(before);   // the first valid line of the oversell attempt was rolled back too
  });
  it('credit limit: blocks online, flags offline, needs credit.override to bypass', async () => {
    const lim = ids.limited;
    const online = await sync(t.drv, { sales: [sale(lim, [{ packId: ids.rl, qty: '5' }])] });
    expect(online.body.results[0].status).toBe('REJECTED'); expect(online.body.results[0].error).toMatch(/Credit limit/);
    const off = await sync(t.drv, { sales: [sale(lim, [{ packId: ids.rl, qty: '5' }], { offline: true })] });
    expect(off.body.results[0].status).toBe('OK'); expect(off.body.results[0].creditLimitExceeded).toBe(true);
    const body = (o: any = {}) => ({ customerId: lim, locationId: ids.wh, lines: [{ packId: ids.r1, qty: 1 }], ...o });
    const m = await api().post('/invoices').set(as(t.mgr)).send(body()); expect(m.status).toBe(409); expect(m.body.code).toBe('CREDIT_LIMIT');
    expect((await api().post('/invoices').set(as(t.mgr)).send(body({ overrideCredit: true }))).status).toBe(409);   // manager lacks the permission
    expect((await api().post('/invoices').set(as(t.admin)).send(body({ overrideCredit: true }))).status).toBe(201);
    expect((await t.db.query(`SELECT count(*)::int n FROM audit_logs WHERE action='CREDIT_OVERRIDE'`)).rows[0].n).toBe(1);
  });
  it('limit check is exact under concurrency: two parallel bills that cannot both fit => one wins', async () => {
    const c = (await api().post('/customers').set(as(t.admin)).send({ type: 'SHOP', name: 'Race Shop', areaId: ids.a1, creditLimit: '120' })).body.id;
    const rs = await Promise.all([1, 2].map(() => api().post('/invoices').set(as(t.admin)).send({ customerId: c, locationId: ids.wh, lines: [{ packId: ids.r1, qty: 2 }] })));
    expect(rs.map(r => r.status).sort()).toEqual([201, 409]); expect(await bal(c)).toBe('100.00');
  });
});

describe('payments and outstanding', () => {
  it('pays oldest invoices first, keeps advances as credit, and reverses cleanly', async () => {
    const c = (await api().post('/customers').set(as(t.admin)).send({ type: 'SHOP', name: 'Pay Shop', areaId: ids.a1 })).body.id;
    const mk = async () => (await api().post('/invoices').set(as(t.mgr)).send({ customerId: c, locationId: ids.wh, lines: [{ packId: ids.r1, qty: 2 }] })).body;
    const i1 = await mk(); const i2 = await mk(); expect(await bal(c)).toBe('200.00');
    const p = await api().post('/payments').set(as(t.mgr)).send({ customerId: c, amount: '150', mode: 'UPI', reference: 'UPI123' }); expect(p.status).toBe(201);
    const st = async (id: string) => (await t.db.query('SELECT payment_status s, paid_amount::text p FROM invoices WHERE id=$1', [id])).rows[0];
    expect(await st(i1.id)).toEqual({ s: 'PAID', p: '100.00' }); expect(await st(i2.id)).toEqual({ s: 'PARTIAL', p: '50.00' }); expect(await bal(c)).toBe('50.00');
    expect((await api().post(`/invoices/${i1.id}/cancel`).set(as(t.mgr)).send({ reason: 'x' })).status).toBe(409);   // has payments
    const adv = await api().post('/payments').set(as(t.mgr)).send({ customerId: c, amount: '80', mode: 'CASH' });
    expect(await bal(c)).toBe('-30.00');                                                                                 // 30 advance stays as credit
    expect((await api().post(`/payments/${adv.body.id}/cancel`).set(as(t.mgr)).send({ reason: 'bounced' })).status).toBe(201);
    expect(await bal(c)).toBe('50.00'); expect(await st(i2.id)).toEqual({ s: 'PARTIAL', p: '50.00' });
    expect((await api().post(`/payments/${p.body.id}/cancel`).set(as(t.mgr)).send({ reason: 'wrong customer' })).status).toBe(201);
    expect(await st(i1.id)).toEqual({ s: 'UNPAID', p: '0.00' }); expect(await bal(c)).toBe('200.00');
    const stockBefore = await stockAt(ids.wh, ids.rice);
    expect((await api().post(`/invoices/${i1.id}/cancel`).set(as(t.mgr)).send({ reason: 'customer refused' })).status).toBe(201);
    expect(await stockAt(ids.wh, ids.rice)).toBe((Number(stockBefore) + 2).toFixed(3)); expect(await bal(c)).toBe('100.00');
    expect((await api().post(`/invoices/${i1.id}/cancel`).set(as(t.mgr)).send({ reason: 'again' })).status).toBe(400);
  });
  it('driver collects a payment later against older invoices created by someone else', async () => {
    const r = await sync(t.drv, { payments: [{ clientTxnId: randomUUID(), tripId: ids.trip, customerId: ids.c1, amount: '185', mode: 'CASH' }] });
    expect(r.body.results[0].status).toBe('OK'); expect(await bal(ids.c1)).toBe('0.00');
    expect((await t.db.query('SELECT payment_status s FROM invoices WHERE id=$1', [ids.inv1])).rows[0].s).toBe('PAID');
  });
  it('outstanding report equals the ledger and shows pending days', async () => {
    const o = (await api().get('/outstanding').set(as(t.mgr))).body;
    expect(o.length).toBeGreaterThan(0);
    for (const r of o) { expect(r.outstanding).toBe(await bal(r.customer_id)); expect(r.pending_days).toBeGreaterThanOrEqual(0); }
    expect(o.find((r: any) => r.customer_id === ids.c1)).toBeUndefined();   // fully paid customers drop off
  });
});

describe('price overrides', () => {
  it('within limits is recorded, below minimum needs Admin approval, managers cannot approve', async () => {
    const bill = (price: string) => api().post('/invoices').set(as(t.mgr)).send({ customerId: ids.shops1[3].id, locationId: ids.wh, lines: [{ packId: ids.r1, qty: 1, soldPrice: price }] });
    expect((await bill('47')).status).toBe(201); expect((await bill('44')).status).toBe(201);
    const pend = (await api().get('/price-overrides').set(as(t.admin))).body; expect(pend).toHaveLength(1); expect(pend[0].modified_price).toBe('44.00');
    expect((await api().post(`/price-overrides/${pend[0].id}/decide`).set(as(t.mgr)).send({ decision: 'APPROVED' })).status).toBe(403);
    expect((await api().post(`/price-overrides/${pend[0].id}/decide`).set(as(t.admin)).send({ decision: 'APPROVED', note: 'ok' })).status).toBe(201);
    expect((await api().get('/price-overrides').set(as(t.admin))).body).toHaveLength(0);
    expect((await t.db.query(`SELECT count(*)::int n FROM price_list_items WHERE price IN (44,47)`)).rows[0].n).toBe(0);   // master price never changed by billing
  });
});

describe('trip close, database-level scoping, tenant isolation, invariants', () => {
  it('closing returns unsold stock and the reconciliation balances', async () => {
    const r = await api().post(`/trips/${ids.trip}/close`).set(as(t.mgr)).send({ unloadToLocationId: ids.wh }); expect(r.status).toBe(201);
    const rec = (await api().get(`/trips/${ids.trip}`).set(as(t.mgr))).body.reconciliation;
    for (const x of rec) { expect(Number(x.loaded) - Number(x.sold) + Number(x.sale_reversed) - Number(x.unloaded)).toBe(Number(x.closing)); expect(Number(x.closing)).toBe(0); }
    expect(await stockAt(ids.veh, ids.rice)).toBe('0.000');
    const late = await sync(t.drv, { sales: [sale(ids.shops1[0].id, [{ packId: ids.r1, qty: 1 }])] }); expect(late.body.results[0].status).toBe('REJECTED');
  });
  it('PostgreSQL itself confines a driver (RLS), independent of the API', async () => {
    const trip2 = (await api().post('/trips').set(as(t.mgr)).send({ driverId: ids.driver, tripDate: ids.today, vehicleLocationId: ids.veh, sourceLocationId: ids.wh, areaIds: [ids.a1] })).body.id;
    const app = new Client({ connectionString: process.env.DATABASE_URL }); await app.connect();
    const q = async (sql: string, role = 'DRIVER', user = ids.driver) => { await app.query('BEGIN'); await app.query(`SELECT set_config('app.business_id',$1,true), set_config('app.role',$2,true), set_config('app.user_id',$3,true)`, [t.businessId, role, user]); const r = await app.query(sql); await app.query('ROLLBACK'); return r.rows; };
    const custAreas = (await q('SELECT DISTINCT area_id FROM customers')).map((r: any) => r.area_id); expect(custAreas).toEqual([ids.a1]);
    expect((await q('SELECT 1 FROM invoices WHERE driver_id IS DISTINCT FROM app_user()'.replace('app_user()', `'${ids.driver}'::uuid`))).length).toBe(0);
    expect(await q('SELECT 1 FROM vendors')).toHaveLength(0); expect(await q('SELECT 1 FROM stock_movements')).toHaveLength(0); expect(await q('SELECT 1 FROM audit_logs')).toHaveLength(0);
    expect(await q(`SELECT 1 FROM party_ledger WHERE party_type='VENDOR'`)).toHaveLength(0);
    expect((await q('SELECT 1 FROM customers', 'MANAGER')).length).toBeGreaterThan((await q('SELECT 1 FROM customers')).length);
    await api().post(`/trips/${trip2}/cancel`).set(as(t.mgr));
    await app.end();
  });
  it('a second business sees nothing of the first, including through reporting views', async () => {
    const b2 = (await t.db.query(`INSERT INTO businesses (name) VALUES ('Other') RETURNING id`)).rows[0].id;
    const { hashPassword } = await import('../src/auth/password');
    await t.db.query(`INSERT INTO users (business_id,name,phone,password_hash,role) VALUES ($1,'O','9222222222',$2,'ADMIN')`, [b2, await hashPassword('Other!pass-1234')]);
    const t2 = await t.login('9222222222', 'Other!pass-1234');
    expect((await api().get('/stock/reconcile').set(as(t2))).body).toEqual([]);
    expect((await api().get('/outstanding').set(as(t2))).body).toEqual([]); expect((await api().get('/customers').set(as(t2))).body).toEqual([]);
    expect((await api().get(`/invoices/${ids.inv1}`).set(as(t2))).status).toBe(404);
    expect((await api().post('/invoices').set(as(t2)).send({ customerId: ids.c1, locationId: ids.wh, lines: [{ packId: ids.r1, qty: 1 }] })).status).toBe(404);   // the other business's customer simply does not exist for them
  });
  it('money and stock invariants hold after everything above', async () => {
    expect((await api().get('/stock/reconcile').set(as(t.admin))).body).toEqual([]);
    const inv = (await t.db.query(`SELECT (SELECT COALESCE(SUM(grand_total),0) FROM invoices WHERE status='POSTED') - (SELECT COALESCE(SUM(amount),0) FROM customer_payments WHERE status='POSTED') AS expected,
                                          (SELECT COALESCE(SUM(debit-credit),0) FROM party_ledger WHERE party_type='CUSTOMER') AS ledger`)).rows[0];
    expect(inv.ledger).toBe(inv.expected);
    const bad = (await t.db.query(`SELECT i.id FROM invoices i LEFT JOIN payment_allocations a ON a.invoice_id=i.id AND a.reversed_at IS NULL GROUP BY i.id HAVING i.paid_amount <> COALESCE(SUM(a.amount),0)`)).rows;
    expect(bad).toEqual([]);
    const neg = (await t.db.query(`SELECT 1 FROM stock_balances WHERE qty < 0`)).rows; expect(neg).toEqual([]);
  });
});

describe('manager: reassign and cancel trips, manage areas', () => {
  it('reassigns driver and vehicle before the trip starts, refuses a vehicle swap once stock is loaded, and cancels an empty trip', async () => {
    const v2 = (await api().post('/vehicles').set(as(t.admin)).send({ regNo: 'TN77ZZ7777', vehicleType: 'Jeeto' })).body;
    const d2 = (await api().post('/users').set(as(t.admin)).send({ name: 'Second Driver', phone: '9000000077', role: 'DRIVER' })).body.user;
    const mk = async (date: string) => (await api().post('/trips').set(as(t.mgr)).send({ driverId: ids.driver, tripDate: date, vehicleLocationId: ids.veh, sourceLocationId: ids.wh, areaIds: [ids.a1] })).body.id;
    const a = await mk('2031-02-01');
    expect((await api().post(`/trips/${a}/reassign`).set(as(t.mgr)).send({})).status).toBe(400);
    expect((await api().post(`/trips/${a}/reassign`).set(as(t.mgr)).send({ vehicleLocationId: v2.location_id })).status).toBe(201);
    expect((await api().post(`/trips/${a}/load`).set(as(t.mgr)).send({ lines: [{ itemId: ids.rice, qty: '1' }] })).status).toBe(201);
    expect((await api().post(`/trips/${a}/reassign`).set(as(t.mgr)).send({ vehicleLocationId: ids.veh })).status).toBe(409);
    expect((await api().post(`/trips/${a}/reassign`).set(as(t.mgr)).send({ driverId: d2.id })).status).toBe(201);
    expect((await api().get(`/trips/${a}`).set(as(t.mgr))).body.driver).toBe('Second Driver');
    expect((await api().post(`/trips/${a}/cancel`).set(as(t.mgr))).status).toBe(400);   // stock is loaded, so close it instead
    const b = await mk('2031-02-02'); expect((await api().post(`/trips/${b}/cancel`).set(as(t.mgr))).status).toBe(201);
    expect((await api().post(`/trips/${b}/reassign`).set(as(t.mgr)).send({ driverId: d2.id })).status).toBe(400);   // cancelled trips cannot be reassigned
    expect((await api().post(`/trips/${a}/reassign`).set(as(t.drv)).send({ driverId: d2.id })).status).toBe(403);
  });
  it('renames and switches off an area; refuses while it is on an open trip', async () => {
    const ar = (await api().post('/areas').set(as(t.admin)).send({ name: 'Temp Area' })).body;
    expect((await api().patch(`/areas/${ar.id}`).set(as(t.admin)).send({ name: 'Temp Area 2' })).body.name).toBe('Temp Area 2');
    expect((await api().patch(`/areas/${ar.id}`).set(as(t.admin)).send({ isActive: false })).body.is_active).toBe(false);
    expect((await api().patch(`/areas/${ids.a1}`).set(as(t.admin)).send({ isActive: false })).status).toBe(409);   // area 1 is on open trips
  });
});

describe('driver: profile and own trip stock', () => {
  it('shows my profile and my trip reconciliation, and nobody else\'s', async () => {
    expect((await api().get('/driver/profile').set(as(t.drv))).body.name).toBeTruthy();
    const trips = (await api().get('/driver/today').set(as(t.drv))).body.trips; const mine = trips[0].id;
    const all = await Promise.all(trips.map(async (x: any) => (await api().get(`/driver/trips/${x.id}/stock`).set(as(t.drv))).body));
    const rows = all.find((r: any[]) => r.length > 0) ?? [];   // at least one of today's trips has stock loaded
    expect(rows.length).toBeGreaterThan(0); expect(rows[0]).toHaveProperty('closing');
    const other = (await t.db.query(`SELECT id FROM trips WHERE driver_id <> $1 LIMIT 1`, [ids.driver])).rows[0];
    if (other) expect((await api().get(`/driver/trips/${other.id}/stock`).set(as(t.drv))).status).toBe(404);
    expect((await api().get(`/driver/trips/${mine}/stock`).set(as(t.mgr))).status).toBe(403);
  });
});
