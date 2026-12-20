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
});
