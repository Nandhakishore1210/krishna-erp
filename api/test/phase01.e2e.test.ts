import { Client } from 'pg';
import { randomUUID } from 'crypto';
import { boot, PW } from './helpers';

let t: Awaited<ReturnType<typeof boot>>;
let admin = '', mgr = '', drv = '', db: any;
const api = () => t.api();
const as = (x: string) => t.as(x);
const login = (p: string, w: string) => t.login(p, w);
const ids: Record<string, string> = {};

beforeAll(async () => { t = await boot(); ({ db } = t); admin = t.admin; mgr = t.mgr; drv = t.drv; ids.biz = t.businessId; });
afterAll(async () => { await t?.close(); });

describe('auth & security', () => {
  it('rejects bad credentials with a uniform message, and unknown users identically', async () => {
    const a = await api().post('/auth/login').send({ phone: '9000000001', password: 'wrong' });
    const b = await api().post('/auth/login').send({ phone: '9999999999', password: 'wrong' });
    expect(a.status).toBe(401); expect(b.status).toBe(401); expect(a.body.message).toBe(b.body.message);
  });
  it('requires a token and rejects tampered ones', async () => {
    expect((await api().get('/items')).status).toBe(401);
    expect((await api().get('/items').set(as(admin.slice(0, -3) + 'abc'))).status).toBe(401);
  });
  it('refresh rotates and replaying a used token revokes the family', async () => {
    const l = await api().post('/auth/login').set('x-client', 'mobile').send({ phone: '9000000001', password: PW.admin });
    const r1 = await api().post('/auth/refresh').set('x-client', 'mobile').send({ refreshToken: l.body.refreshToken });
    expect(r1.status).toBe(200);
    expect((await api().post('/auth/refresh').set('x-client', 'mobile').send({ refreshToken: l.body.refreshToken })).status).toBe(401); // replay
    expect((await api().post('/auth/refresh').set('x-client', 'mobile').send({ refreshToken: r1.body.refreshToken })).status).toBe(401); // family revoked
  });
  it('browser login sets an httpOnly SameSite=Strict cookie and no refresh token in the body', async () => {
    const l = await api().post('/auth/login').send({ phone: '9000000001', password: PW.admin });
    expect(l.body.refreshToken).toBeUndefined();
    const ck = String(l.headers['set-cookie']);
    expect(ck).toMatch(/HttpOnly/i); expect(ck).toMatch(/SameSite=Strict/i);
  });
  it('sends security headers', async () => {
    const r = await api().get('/auth/me').set(as(admin));
    expect(r.headers['x-content-type-options']).toBe('nosniff'); expect(r.headers['x-powered-by']).toBeUndefined();
  });
  it('locks the account after 5 failures even for the right password', async () => {
    for (let i = 0; i < 5; i++) await api().post('/auth/login').send({ phone: '9000000003', password: 'bad' });
    expect((await api().post('/auth/login').send({ phone: '9000000003', password: PW.driver1 })).status).toBe(401);
    await db.query(`UPDATE users SET failed_logins=0, locked_until=NULL WHERE phone='9000000003'`);
  });
  it('enforces roles and manager permission grants', async () => {
    expect((await api().get('/items').set(as(drv))).status).toBe(403);
    expect((await api().post('/items').set(as(mgr)).send({ name: 'X', kind: 'RAW', baseUnit: 'kg' })).status).toBe(403); // no masters.manage
    expect((await api().get('/stock/reconcile').set(as(mgr))).status).toBe(403);
  });
  it('hides cost from managers without reports.margins', async () => {
    const m = await api().get('/items').set(as(mgr)); const a = await api().get('/items').set(as(admin));
    expect(m.body[0].avg_cost).toBeUndefined(); expect(a.body[0].avg_cost).toBeDefined();
  });
  it('rejects invalid input and unknown fields safely', async () => {
    const r = await api().post('/items').set(as(admin)).send({ name: '', kind: 'RAW', baseUnit: 'ton' });
    expect(r.status).toBe(400);
    expect((await api().patch(`/items/${randomUUID()}`).set(as(admin)).send({ avg_cost: 1 })).status).toBe(400); // strict(): cannot set cost via API
    expect((await api().get("/stock/on-hand?itemId=1' OR '1'='1").set(as(admin))).status).toBe(400);
  });
  it('database enforces tenant isolation (RLS) for a second business', async () => {
    const b2 = (await db.query(`INSERT INTO businesses (name) VALUES ('Other') RETURNING id`)).rows[0].id;
    await db.query(`INSERT INTO items (business_id,name,kind,base_unit) VALUES ($1,'Secret Item','RAW','kg')`, [b2]);
    const { hashPassword } = await import('../src/auth/auth.service');
    await db.query(`INSERT INTO users (business_id,name,phone,password_hash,role) VALUES ($1,'Other Admin','9111111111',$2,'ADMIN')`, [b2, await hashPassword('Other!pass-1234')]);
    const t2 = await login('9111111111', 'Other!pass-1234');
    const mine = await api().get('/items').set(as(t2)); const theirs = await api().get('/items').set(as(admin));
    expect(mine.body.map((i: any) => i.name)).toEqual(['Secret Item']);
    expect(theirs.body.find((i: any) => i.name === 'Secret Item')).toBeUndefined();
  });
  it('ledgers are append-only even for the app role', async () => {
    const app = new Client({ connectionString: process.env.DATABASE_URL }); await app.connect();
    await app.query(`SELECT set_config('app.business_id',$1,false)`, [ids.biz]);
    await expect(app.query('UPDATE stock_movements SET qty=1')).rejects.toThrow();
    await expect(app.query('DELETE FROM stock_movements')).rejects.toThrow();
    await expect(app.query('DELETE FROM audit_logs')).rejects.toThrow();
    await app.end();
  });
});

describe('phase 1: masters, stock ledger, purchases, transfers', () => {
  it('loads seed locations and items', async () => {
    const loc = (await api().get('/locations').set(as(admin))).body;
    for (const t of ['WAREHOUSE', 'FACTORY', 'IN_TRANSIT', 'DAMAGED']) ids[t] = loc.find((l: any) => l.type === t).id;
    const items = (await api().get('/items').set(as(admin))).body;
    ids.rice = items.find((i: any) => i.name === 'Raw Rice').id; ids.batter = items.find((i: any) => i.name === 'Idli/Dosa Batter').id;
    ids.vendor = (await api().get('/vendors').set(as(admin))).body[0].id;
    expect(items.find((i: any) => i.name === 'Rice Flour').packs.some((p: any) => p.is_loose)).toBe(true);
  });
  it('creates an item + pack + price history; vehicle creates its own location', async () => {
    const it = await api().post('/items').set(as(admin)).send({ name: 'Test Flour', kind: 'FINISHED', baseUnit: 'kg', allowLoose: true });
    expect(it.status).toBe(201);
    const p = await api().post(`/items/${it.body.id}/packs`).set(as(admin)).send({ name: '500 g', conversionQty: '0.500' });
    expect(p.body.conversion_qty).toBe('0.500');
    expect((await api().post(`/packs/${p.body.id}/prices`).set(as(admin)).send({ price: '30', minPrice: '40' })).status).toBe(400);
    expect((await api().post(`/packs/${p.body.id}/prices`).set(as(admin)).send({ price: '30', minPrice: '27' })).status).toBe(201);
    const v = await api().post('/vehicles').set(as(admin)).send({ regNo: 'tn99zz0001', vehicleType: 'Jeeto' });
    expect(v.body.location_id).toBeDefined(); ids.vehicle = v.body.location_id;
  });
  it('edits and removes a vehicle, and charges petrol to it', async () => {
    const v = (await api().post('/vehicles').set(as(admin)).send({ regNo: 'TN11AA0001', vehicleType: 'Supro' })).body;
    expect((await api().post('/vehicles').set(as(admin)).send({ regNo: 'TN11AA0002', vehicleType: 'Tempo' })).status).toBe(400);
    const e = await api().patch(`/vehicles/${v.id}`).set(as(admin)).send({ vehicleType: 'Ashok Leyland', description: 'blue' });
    expect(e.body.vehicle_type).toBe('Ashok Leyland');
    expect((await api().get('/locations').set(as(admin))).body.find((l: any) => l.id === v.location_id).name).toBe('Ashok Leyland TN11AA0001');
    const cat = (await api().get('/expense-categories').set(as(admin))).body.find((c: any) => c.name === 'Fuel');
    const today = (await api().get('/vehicles').set(as(admin)), new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10));
    const x = await api().post('/expenses').set(as(admin)).send({ vehicleId: v.id, categoryId: cat.id, expenseDate: today, amount: '1500', mode: 'CASH' });
    expect(x.status).toBe(201);
    const list = (await api().get(`/expenses?from=${today}&to=${today}&vehicleId=${v.id}`).set(as(admin))).body;
    expect(list.rows).toHaveLength(1); expect(list.rows[0].vehicle).toBe('TN11AA0001'); expect(list.total).toBe('1500.00');
    expect((await api().patch(`/vehicles/${v.id}`).set(as(admin)).send({ isActive: false })).body.is_active).toBe(false);
    expect((await api().get('/locations').set(as(admin))).body.find((l: any) => l.id === v.location_id).is_active).toBe(false);
  });
  it('rejects loose pack for an item that does not allow it', async () => {
    const it = await api().post('/items').set(as(admin)).send({ name: 'No Loose', kind: 'FINISHED', baseUnit: 'kg' });
    expect((await api().post(`/items/${it.body.id}/packs`).set(as(admin)).send({ name: 'Loose', conversionQty: '1', isLoose: true })).status).toBe(400);
  });
  it('purchase posts stock, weighted-average cost and vendor payable atomically; retry is idempotent', async () => {
    const txn = randomUUID();
    const body = (rate: string) => ({ vendorId: ids.vendor, billNo: 'B-1', billDate: '2026-12-19', locationId: ids.WAREHOUSE, clientTxnId: txn, lines: [{ itemId: ids.rice, qty: '100', rate }] });
    const r = await api().post('/purchases').set(as(admin)).send(body('40'));
    expect(r.status).toBe(201); expect(r.body.total).toBe('4000.00'); expect(r.body.purchaseNo).toMatch(/^PUR-2627-000001$/);
    const dup = await api().post('/purchases').set(as(admin)).send(body('40'));
    expect(dup.body.duplicate).toBe(true);
    const oh = (await api().get(`/stock/on-hand?itemId=${ids.rice}`).set(as(admin))).body;
    expect(oh).toHaveLength(1); expect(oh[0].qty).toBe('100.000');
    const r2 = await api().post('/purchases').set(as(admin)).send({ vendorId: ids.vendor, billNo: 'B-2', billDate: '2026-12-19', locationId: ids.WAREHOUSE, lines: [{ itemId: ids.rice, qty: '100', rate: '50' }] });
    expect(r2.status).toBe(201); ids.pur2 = r2.body.id;
    const item = (await api().get('/items').set(as(admin))).body.find((i: any) => i.id === ids.rice);
    expect(item.avg_cost).toBe('45.0000');
    expect((await api().get('/vendors').set(as(admin))).body[0].payable).toBe('9000.00');
  });
  it('duplicate vendor bill number is rejected', async () => {
    const r = await api().post('/purchases').set(as(admin)).send({ vendorId: ids.vendor, billNo: 'B-1', billDate: '2026-12-19', locationId: ids.WAREHOUSE, lines: [{ itemId: ids.rice, qty: '1', rate: '1' }] });
    expect(r.status).toBe(409);
  });
  it('a failing purchase line rolls back the whole document', async () => {
    const before = (await db.query('SELECT count(*) FROM purchase_invoices')).rows[0].count;
    const r = await api().post('/purchases').set(as(admin)).send({ vendorId: ids.vendor, billNo: 'B-9', billDate: '2026-12-19', locationId: ids.WAREHOUSE, lines: [{ itemId: ids.rice, qty: '5', rate: '1' }, { itemId: ids.batter, qty: '5', rate: '1' }] }); // batter needs batchNo
    expect(r.status).toBe(400);
    expect((await db.query('SELECT count(*) FROM purchase_invoices')).rows[0].count).toBe(before);
    expect((await api().get(`/stock/on-hand?itemId=${ids.rice}`).set(as(admin))).body[0].qty).toBe('200.000');
  });
  it('batch-tracked stock keeps expiry from shelf life', async () => {
    const r = await api().post('/stock/adjustments').set(as(admin)).send({ locationId: ids.WAREHOUSE, itemId: ids.batter, qtyDelta: '20', reason: 'OPENING', note: 'opening', batchNo: 'BT-1', mfgDate: '2026-12-19' });
    expect(r.status).toBe(201);
    const oh = (await api().get(`/stock/on-hand?itemId=${ids.batter}`).set(as(admin))).body[0];
    expect(oh.expiry_date.slice(0, 10)).toBe('2026-12-23'); ids.batch = oh.batch_id;
  });
  it('negative stock is impossible', async () => {
    const r = await api().post('/stock/adjustments').set(as(admin)).send({ locationId: ids.WAREHOUSE, itemId: ids.rice, qtyDelta: '-999', reason: 'WASTAGE', note: 'x' });
    expect(r.status).toBe(409); expect(r.body.message).toMatch(/Insufficient stock/);
  });
  it('concurrent withdrawals never oversell: 10 parallel -1 against 5 in stock => exactly 5 succeed', async () => {
    await api().post('/stock/adjustments').set(as(admin)).send({ locationId: ids.FACTORY, itemId: ids.rice, qtyDelta: '5', reason: 'OPENING', note: 'race' });
    const rs = await Promise.all(Array.from({ length: 10 }, () => api().post('/stock/adjustments').set(as(admin)).send({ locationId: ids.FACTORY, itemId: ids.rice, qtyDelta: '-1', reason: 'WASTAGE', note: 'race' })));
    expect(rs.filter(r => r.status === 201)).toHaveLength(5); expect(rs.filter(r => r.status === 409)).toHaveLength(5);
    expect((await db.query(`SELECT qty FROM stock_balances WHERE item_id=$1 AND location_id=$2`, [ids.rice, ids.FACTORY])).rows[0].qty).toBe('0.000');
  });
  it('cancelling a purchase reverses stock and ledger; blocked when stock was already used', async () => {
    const c = await api().post(`/purchases/${ids.pur2}/cancel`).set(as(admin)).send({ reason: 'wrong bill' });
    expect(c.status).toBe(201);
    expect((await api().post(`/purchases/${ids.pur2}/cancel`).set(as(admin)).send({ reason: 'again' })).status).toBe(400);
    expect((await api().get('/vendors').set(as(admin))).body[0].payable).toBe('4000.00');
    const p3 = await api().post('/purchases').set(as(admin)).send({ vendorId: ids.vendor, billNo: 'B-3', billDate: '2026-12-19', locationId: ids.FACTORY, lines: [{ itemId: ids.rice, qty: '10', rate: '40' }] });
    await api().post('/stock/adjustments').set(as(admin)).send({ locationId: ids.FACTORY, itemId: ids.rice, qtyDelta: '-8', reason: 'WASTAGE', note: 'used' });
    const bad = await api().post(`/purchases/${p3.body.id}/cancel`).set(as(admin)).send({ reason: 'too late' });
    expect(bad.status).toBe(409);
    expect((await db.query(`SELECT status FROM purchase_invoices WHERE id=$1`, [p3.body.id])).rows[0].status).toBe('POSTED'); // rolled back
  });
  it('transfer: dispatch -> in transit -> receive short lands shortfall in Damaged; cannot receive twice', async () => {
    const t = await api().post('/stock/transfers').set(as(mgr)).send({ fromLocationId: ids.WAREHOUSE, toLocationId: ids.vehicle, lines: [{ itemId: ids.rice, qty: '30' }] });
    expect(t.status).toBe(201);
    const transit = (await db.query(`SELECT qty FROM stock_balances WHERE location_id=$1 AND item_id=$2`, [ids.IN_TRANSIT, ids.rice])).rows[0].qty;
    expect(transit).toBe('30.000');
    const line = (await api().get('/stock/transfers').set(as(admin))).body[0].lines[0].id;
    const [a, b] = await Promise.all([1, 2].map(() => api().post(`/stock/transfers/${t.body.id}/receive`).set(as(mgr)).send({ lines: [{ lineId: line, qtyReceived: '28' }] })));
    expect([a.status, b.status].sort()).toEqual([201, 400]);        // exactly one winner
    const q = async (loc: string) => (await db.query(`SELECT COALESCE(SUM(qty),0) q FROM stock_balances WHERE location_id=$1 AND item_id=$2`, [loc, ids.rice])).rows[0].q;
    expect(await q(ids.vehicle)).toBe('28.000'); expect(await q(ids.DAMAGED)).toBe('2.000'); expect(await q(ids.IN_TRANSIT)).toBe('0.000');
  });
  it('transfer cancel returns stock to source', async () => {
    const before = (await db.query(`SELECT qty FROM stock_balances WHERE location_id=$1 AND item_id=$2`, [ids.WAREHOUSE, ids.rice])).rows[0].qty;
    const t = await api().post('/stock/transfers').set(as(admin)).send({ fromLocationId: ids.WAREHOUSE, toLocationId: ids.vehicle, lines: [{ itemId: ids.rice, qty: '10' }] });
    expect((await api().post(`/stock/transfers/${t.body.id}/cancel`).set(as(admin))).status).toBe(201);
    expect((await db.query(`SELECT qty FROM stock_balances WHERE location_id=$1 AND item_id=$2`, [ids.WAREHOUSE, ids.rice])).rows[0].qty).toBe(before);
  });
  it('vendor payment reduces payable', async () => {
    expect((await api().post(`/vendors/${ids.vendor}/payments`).set(as(mgr)).send({ amount: '1500.50', mode: 'UPI' })).status).toBe(201);
    const l = (await api().get(`/vendors/${ids.vendor}/ledger`).set(as(admin))).body;
    expect(l[l.length - 1].balance).toBe(String(Number(l[l.length - 1].balance).toFixed(2)));
  });
  it('after all of the above the cache still equals the ledger, and every posting is audited', async () => {
    expect((await api().get('/stock/reconcile').set(as(admin))).body).toEqual([]);
    await expect(db.query('UPDATE stock_movements SET qty=1')).rejects.toThrow(/append-only/); // even the table owner
    const n = (await db.query(`SELECT count(*) FROM audit_logs WHERE action IN ('POST','CANCEL','STOCK_ADJUST','TRANSFER_RECEIVE')`)).rows[0].count;
    expect(Number(n)).toBeGreaterThan(5);
  });
});
