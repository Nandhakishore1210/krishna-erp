import { randomUUID } from 'crypto';
import { boot } from './helpers';

let t: Awaited<ReturnType<typeof boot>>;
const api = () => t.api(); const as = (x: string) => t.as(x);
const ids: Record<string, any> = {};

beforeAll(async () => {
  t = await boot();
  const loc = (await api().get('/locations').set(as(t.admin))).body; const L = (ty: string) => loc.find((l: any) => l.type === ty).id;
  ids.wh = L('WAREHOUSE'); ids.veh = loc.find((l: any) => l.type === 'VEHICLE').id;
  const items = (await api().get('/items').set(as(t.admin))).body; const rice = items.find((i: any) => i.name === 'Rice Flour');
  ids.item = rice.id; ids.pack = rice.packs.find((p: any) => p.name === '1 kg pack').id;
  await api().post('/stock/adjustments').set(as(t.admin)).send({ reason: 'OPENING', note: 'o', locationId: ids.wh, itemId: ids.item, qtyDelta: '200', unitCost: '30' });
  ids.driver = (await t.db.query(`SELECT id FROM users WHERE phone='9000000003'`)).rows[0].id;
  ids.today = (await t.db.query(`SELECT biz_today()::text d`)).rows[0].d;
  const custs = (await api().get('/customers').set(as(t.admin))).body.filter((c: any) => c.type === 'SHOP'); ids.c1 = custs[0].id; ids.c2 = custs[1].id;
  const tr = await api().post('/trips').set(as(t.admin)).send({ driverId: ids.driver, tripDate: ids.today, vehicleLocationId: ids.veh, sourceLocationId: ids.wh, areaIds: [custs[0].area_id, custs[1].area_id] }); ids.trip = tr.body.id;
  await api().post(`/trips/${ids.trip}/load`).set(as(t.admin)).send({ lines: [{ itemId: ids.item, qty: '100' }] });
  await api().post(`/driver/trips/${ids.trip}/start`).set(as(t.drv));
});
afterAll(async () => { await t?.close(); });

const sale = (customerId: string, qty: string, pay?: { amount: string; mode: string }) => ({ clientTxnId: randomUUID(), tripId: ids.trip, customerId, lines: [{ packId: ids.pack, qty }], payment: pay });

describe('Phase 6 — driver day report, cash count, downloads', () => {
  it('day report lists each shop with billed, collected and pending', async () => {
    const r = await api().post('/driver/sync').set(as(t.drv)).send({ sales: [sale(ids.c1, '3', { amount: '100', mode: 'CASH' }), sale(ids.c2, '3', { amount: '60', mode: 'UPI' })] });
    expect(r.body.results.map((x: any) => x.status)).toEqual(['OK', 'OK']);
    const d = (await api().get('/driver/day-report').set(as(t.drv))).body;
    expect(d.shops).toHaveLength(2); expect(d.invoices).toHaveLength(2);
    const s1 = d.shops.find((s: any) => s.customer_id === ids.c1);
    expect(Number(s1.billed)).toBeGreaterThan(0); expect(s1.cash).toBe('100.00'); expect(Number(s1.pending)).toBe(Number(s1.billed) - 100);
    expect(d.totals.cash).toBe('100.00'); expect(d.totals.upi).toBe('60.00'); expect(d.expectedCash).toBe('100.00'); expect(d.denominations).not.toContain(2000);
    expect(d.invoices.map((i: any) => i.payment_status).sort()).toEqual(['PARTIAL', 'PARTIAL']);
  });

  it('end trip: counts notes and coins, rejects a 2000 note, needs a reason when short, and only once a day', async () => {
    const post = (b: any) => api().post('/driver/end-trip').set(as(t.drv)).send(b);
    expect((await post({ denominations: { '2000': 1 } })).status).toBe(400);
    const short = await post({ denominations: { '50': 1, '20': 2 } });                 // 90 counted, 100 expected
    expect(short.status).toBe(400); expect(short.body.message).toMatch(/note explaining/i);
    const ok = await post({ denominations: { '50': 1, '20': 2, '10': 1 } });            // 100
    expect(ok.status).toBe(201); expect(ok.body).toMatchObject({ counted: '100.00', expectedCash: '100.00', difference: '0.00' });
    expect((await post({ denominations: { '100': 1 } })).status).toBe(409);
    const d = (await api().get('/driver/day-report').set(as(t.drv))).body; expect(d.count).toMatchObject({ counted_total: '100.00', denominations: { '50': 1, '20': 2, '10': 1 } });
  });

  it('manager sees the driver count on the settlement screen; other drivers cannot read it', async () => {
    const mgr = (await t.db.query(`SELECT id FROM users WHERE phone='9000000002'`)).rows[0].id;
    const cur = (await api().get('/users').set(as(t.admin))).body.find((u: any) => u.id === mgr).permissions;
    await api().put(`/users/${mgr}/permissions`).set(as(t.admin)).send({ codes: [...cur, 'cash.settle', 'reports.export'] });
    const e = (await api().get(`/settlements/expected?driverId=${ids.driver}&date=${ids.today}`).set(as(t.mgr))).body;
    expect(e.driverCount).toMatchObject({ counted_total: '100.00' });
    expect((await t.db.query(`SELECT count(*)::int n FROM driver_cash_counts`)).rows[0].n).toBe(1);
  });

  it('reports download as rows for any period; managers need the permission; payroll is admin only', async () => {
    const q = (type: string, tok = t.admin) => api().get(`/reports/export?type=${type}&from=${ids.today.slice(0, 4)}-01-01&to=${ids.today}`).set(as(tok));
    const s = await q('sales'); expect(s.status).toBe(200); expect(s.body.rows).toHaveLength(2); expect(Number(s.body.totals.total)).toBeGreaterThan(0);
    expect((await q('collections')).body.rows).toHaveLength(2);
    expect((await q('outstanding')).body.rows.length).toBe(2);
    expect((await q('drivercash')).body.rows[0]).toMatchObject({ counted: '100.00' });
    for (const ty of ['expenses', 'purchases', 'vendors', 'stock', 'attendance', 'payroll']) expect((await q(ty)).status).toBe(200);
    expect((await q('sales', t.mgr)).status).toBe(200);
    expect((await q('payroll', t.mgr)).status).toBe(403);
    expect((await q('sales', t.drv)).status).toBe(403);
    expect((await q('nothing')).status).toBe(400);
    expect((await api().get(`/reports/export?type=sales&from=2020-01-01&to=2026-01-01`).set(as(t.admin))).status).toBe(400);   // longer than a year
  });

  it('duplicates are refused everywhere, ignoring capitals and extra spaces; customers can be edited', async () => {
    const dup = async (res: any, msg: RegExp) => { expect(res.status).toBe(409); expect(res.body.message).toMatch(msg); };
    const areas = (await api().get('/areas').set(as(t.admin))).body;
    // products and packs
    const items = (await api().get('/items').set(as(t.admin))).body;
    await dup(await api().post('/items').set(as(t.admin)).send({ name: '  rice   FLOUR ', kind: 'FINISHED', baseUnit: 'kg', gstRate: 0 }), /product with this name/i);
    await dup(await api().post(`/items/${ids.item}/packs`).set(as(t.admin)).send({ name: '1 KG  pack', conversionQty: '1' }), /pack with that name/i);
    // vendors
    const v = await api().post('/vendors').set(as(t.admin)).send({ name: 'Sri Ram Traders', phone: '9811111111', gstin: '33ABCDE1234F1Z5' }); expect(v.status).toBe(201);
    await dup(await api().post('/vendors').set(as(t.admin)).send({ name: 'sri  ram TRADERS' }), /vendor with this name/i);
    await dup(await api().post('/vendors').set(as(t.admin)).send({ name: 'Other Name', phone: '9811111111' }), /vendor already has this phone/i);
    await dup(await api().post('/vendors').set(as(t.admin)).send({ name: 'Another One', gstin: '33ABCDE1234F1Z5' }), /GSTIN/i);
    // area, vehicle
    await dup(await api().post('/areas').set(as(t.admin)).send({ name: ' ' + areas[0].name.toUpperCase() + ' ' }), /area with this name/i);
    const veh = await api().post('/vehicles').set(as(t.admin)).send({ regNo: 'TN 09 AB 5555', vehicleType: 'Supro', description: 'x' }); expect(veh.status).toBe(201);
    await dup(await api().post('/vehicles').set(as(t.admin)).send({ regNo: 'tn09-ab5555', vehicleType: 'Supro', description: 'y' }), /registration number/i);
    // customers: same name in the same area or same phone is refused; same name in another area is fine
    const mk = (b: any) => api().post('/customers').set(as(t.admin)).send({ type: 'SHOP', areaId: areas[0].id, ...b });
    const a = await mk({ name: 'Murugan Stores', phone: '9822222222' }); expect(a.status).toBe(201);
    await dup(await mk({ name: '  murugan   stores ' }), /already exists in this area/i);
    await dup(await mk({ name: 'Different Shop', phone: '9822222222' }), /phone number/i);
    if (areas.length > 1) expect((await mk({ name: 'Murugan Stores', areaId: areas[1].id })).status).toBe(201);
    // editing: change fields, clear the phone, and the same duplicate rules apply on edit
    const b = await mk({ name: 'Velan Stores', phone: '9833333333' }); expect(b.status).toBe(201);
    await dup(await api().patch(`/customers/${b.body.id}`).set(as(t.admin)).send({ phone: '9822222222' }), /phone number/i);
    await dup(await api().patch(`/customers/${b.body.id}`).set(as(t.admin)).send({ name: 'MURUGAN STORES' }), /already exists in this area/i);
    const ok = await api().patch(`/customers/${b.body.id}`).set(as(t.admin)).send({ name: 'Velan Super Stores', ownerName: 'Velan', phone: '', address: 'Main Rd' });
    expect(ok.status).toBe(200); expect(ok.body).toMatchObject({ name: 'Velan Super Stores', owner_name: 'Velan', phone: null, address: 'Main Rd' });
    expect((await api().patch(`/customers/${b.body.id}`).set(as(t.admin)).send({ isActive: false })).body.is_active).toBe(false);
    void items;
  });

  it('vendors, products and packs can be edited; prices need their own permission and keep history', async () => {
    const mgrId = (await t.db.query(`SELECT id FROM users WHERE phone='9000000002'`)).rows[0].id;
    const v1 = (await api().post('/vendors').set(as(t.admin)).send({ name: 'Edit Vendor A', phone: '9844444444' })).body;
    const v2 = (await api().post('/vendors').set(as(t.admin)).send({ name: 'Edit Vendor B' })).body;
    expect((await api().patch(`/vendors/${v2.id}`).set(as(t.admin)).send({ name: 'edit  vendor a' })).status).toBe(409);
    expect((await api().patch(`/vendors/${v2.id}`).set(as(t.admin)).send({ phone: '9844444444' })).status).toBe(409);
    const e1 = await api().patch(`/vendors/${v1.id}`).set(as(t.admin)).send({ name: 'Edit Vendor A2', phone: '', address: 'Poolambadi', isActive: false });
    expect(e1.status).toBe(200); expect(e1.body).toMatchObject({ name: 'Edit Vendor A2', phone: null, address: 'Poolambadi', is_active: false });

    const flour = (await api().get('/items').set(as(t.admin))).body.find((i: any) => i.name === 'Rice Flour');
    const pk = flour.packs.find((p: any) => p.name === '500 g pack');
    expect((await api().patch(`/packs/${pk.id}`).set(as(t.admin)).send({ name: '1 kg pack' })).status).toBe(409);
    expect((await api().patch(`/packs/${pk.id}`).set(as(t.admin)).send({ name: '500 g pouch', sku: 'RF-500' })).body).toMatchObject({ name: '500 g pouch', sku: 'RF-500' });
    expect((await api().patch(`/items/${flour.id}`).set(as(t.admin)).send({ gstRate: 5, minStock: 10 })).body).toMatchObject({ gst_rate: '5.00' });

    const setP = (tok: string, body: any) => api().post(`/packs/${pk.id}/prices`).set(as(tok)).send(body);
    expect((await setP(t.mgr, { price: '30' })).status).toBe(403);
    const cur = (await api().get('/users').set(as(t.admin))).body.find((u: any) => u.id === mgrId).permissions;
    await api().put(`/users/${mgrId}/permissions`).set(as(t.admin)).send({ codes: [...cur, 'prices.manage'] });
    expect((await setP(t.mgr, { price: '35', minPrice: '30' })).status).toBe(201);
    expect((await setP(t.mgr, { price: '40', minPrice: '45' })).status).toBe(400);
    const after = (await api().get('/items').set(as(t.mgr))).body.find((i: any) => i.name === 'Rice Flour').packs.find((p: any) => p.id === pk.id);
    expect(after.prices.ALL).toMatchObject({ price: '35.00', min_price: '30.00' });
    expect((await api().get(`/packs/${pk.id}/prices`).set(as(t.mgr))).body.length).toBeGreaterThanOrEqual(2);   // the old price is still in the history
    expect((await api().patch(`/items/${flour.id}`).set(as(t.mgr)).send({ gstRate: 12 })).status).toBe(403);   // managers cannot edit products
  });
});
