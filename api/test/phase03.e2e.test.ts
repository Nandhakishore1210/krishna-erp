import { randomUUID } from 'crypto';
import { boot } from './helpers';

let t: Awaited<ReturnType<typeof boot>>;
const api = () => t.api(); const as = (x: string) => t.as(x);
const ids: Record<string, any> = {};
const stockAt = async (loc: string, item: string, batchNo?: string) => (await t.db.query(
  `SELECT COALESCE(SUM(b.qty),0)::text q FROM stock_balances b LEFT JOIN batches x ON x.id=b.batch_id WHERE b.location_id=$1 AND b.item_id=$2 AND ($3::text IS NULL OR x.batch_no=$3)`, [loc, item, batchNo ?? null])).rows[0].q;
const sync = (token: string, body: any) => api().post('/driver/sync').set(as(token)).send(body);
const bal = async (cust: string) => (await t.db.query(`SELECT COALESCE(SUM(debit-credit),0)::text b FROM party_ledger WHERE party_type='CUSTOMER' AND party_id=$1`, [cust])).rows[0].b;
const ret = (lines: any[], extra: any = {}) => ({ clientTxnId: randomUUID(), customerId: ids.cust, tripId: ids.trip, returnType: 'DAMAGED', reason: 'torn pack', lines, ...extra });

beforeAll(async () => {
  t = await boot();
  const loc = (await api().get('/locations').set(as(t.admin))).body; const L = (type: string) => loc.find((l: any) => l.type === type).id;
  Object.assign(ids, { fac: L('FACTORY'), wh: L('WAREHOUSE'), insp: L('INSPECTION'), dmg: L('DAMAGED'), exp: L('EXPIRED'), waste: L('WASTAGE'), veh: loc.find((l: any) => l.type === 'VEHICLE').id });
  const items = (await api().get('/items').set(as(t.admin))).body; const it = (n: string) => items.find((i: any) => i.name === n);
  const pack = (n: string, p: string) => it(n).packs.find((x: any) => x.name === p).id;
  Object.assign(ids, { batter: it('Idli/Dosa Batter').id, rice: it('Raw Rice').id, urad: it('Urad Dal').id, cover: it('Packing Cover 500 g').id, flour: it('Rice Flour').id, chap: it('Chappati').id,
    b500: pack('Idli/Dosa Batter', '500 g pack'), b1: pack('Idli/Dosa Batter', '1 kg pack'), rl: pack('Rice Flour', 'Loose (per kg)') });
  const open = (body: any) => api().post('/stock/adjustments').set(as(t.admin)).send({ reason: 'OPENING', note: 'opening', ...body });
  await open({ locationId: ids.fac, itemId: ids.rice, qtyDelta: '500', unitCost: '30' });
  await open({ locationId: ids.fac, itemId: ids.urad, qtyDelta: '200', unitCost: '80' });
  await open({ locationId: ids.fac, itemId: ids.cover, qtyDelta: '500', unitCost: '1.2' });
  await open({ locationId: ids.wh, itemId: ids.batter, qtyDelta: '20', unitCost: '40', batchNo: 'BT-RET', expiryDate: '2099-01-01' });
  await open({ locationId: ids.wh, itemId: ids.flour, qtyDelta: '200', unitCost: '30' });
  await open({ locationId: ids.wh, itemId: ids.chap, qtyDelta: '10', unitCost: '5', batchNo: 'CH-OLD', expiryDate: '2020-01-01' });
  ids.driver = (await t.db.query(`SELECT id FROM users WHERE phone='9000000003'`)).rows[0].id;
  ids.today = (await t.db.query(`SELECT biz_today()::text d`)).rows[0].d;
  // before any grant the manager may not touch production / returns / settlements
  ids.noPerm = [(await api().get('/recipes').set(as(t.mgr))).status, (await api().get('/returns').set(as(t.mgr))).status, (await api().get('/settlements/balances').set(as(t.mgr))).status];
  const mgr = (await t.db.query(`SELECT id FROM users WHERE phone='9000000002'`)).rows[0].id;
  const cur = (await api().get('/users').set(as(t.admin))).body.find((u: any) => u.id === mgr).permissions;
  await api().put(`/users/${mgr}/permissions`).set(as(t.admin)).send({ codes: [...cur, 'production.manage', 'returns.inspect', 'cash.settle', 'stock.adjust'] });
});
afterAll(async () => { await t?.close(); });

describe('Phase 3 — production', () => {
  const recipe = () => ({ outputItemId: ids.batter, name: 'Idli batter 100 kg', outputQty: '100',
    lines: [{ itemId: ids.rice, qty: '70' }, { itemId: ids.urad, qty: '18' }], packaging: [{ packId: ids.b500, itemId: ids.cover, qtyPerPack: '1' }] });
  const produce = (o: any = {}) => ({ clientTxnId: randomUUID(), recipeId: ids.recipe, locationId: ids.fac, productionDate: ids.today, scale: '0.5',
    output: [{ packId: ids.b500, packs: '60' }, { packId: ids.b1, packs: '15' }], overheadCost: '100', ...o });

  it('needs the production permission; drivers are shut out', async () => {
    expect(ids.noPerm).toEqual([403, 403, 403]);
    expect((await api().get('/recipes').set(as(t.drv))).status).toBe(403);
  });

  it('creates a recipe and validates its parts', async () => {
    expect((await api().post('/recipes').set(as(t.mgr)).send({ ...recipe(), lines: [{ itemId: ids.batter, qty: '1' }] })).status).toBe(400);   // finished item as ingredient
    expect((await api().post('/recipes').set(as(t.mgr)).send({ ...recipe(), packaging: [{ packId: ids.b500, itemId: ids.rice, qtyPerPack: '1' }] })).status).toBe(400);   // not a packaging item
    const r = await api().post('/recipes').set(as(t.mgr)).send(recipe());
    expect(r.status).toBe(201); expect(r.body.version).toBe(1); ids.recipe = r.body.id;
    const list = (await api().get('/recipes').set(as(t.mgr))).body;
    expect(list[0].lines).toHaveLength(2); expect(list[0].packaging).toHaveLength(1);
  });

  it('posts a batch: consumes raw + packaging, costs it, makes a batch with expiry = date + shelf life', async () => {
    const r = await api().post('/production').set(as(t.mgr)).send(produce());
    expect(r.status).toBe(201); ids.p1 = r.body;
    expect(r.body).toMatchObject({ plannedOutput: '50.000', actualOutput: '45.000', wastage: '5.000', materialCost: '1770.00', packagingCost: '72.00', totalCost: '1942.00', unitCost: '43.1556' });
    expect(await stockAt(ids.fac, ids.rice)).toBe('465.000'); expect(await stockAt(ids.fac, ids.urad)).toBe('191.000'); expect(await stockAt(ids.fac, ids.cover)).toBe('440.000');
    expect(await stockAt(ids.fac, ids.batter, r.body.batchNo)).toBe('45.000');
    const bt = (await t.db.query(`SELECT (expiry_date - mfg_date) AS days, unit_cost::text FROM batches WHERE batch_no=$1`, [r.body.batchNo])).rows[0];
    expect(bt.days).toBe(4); expect(bt.unit_cost).toBe('43.1556');
    const avg = Number((await t.db.query('SELECT avg_cost::text a FROM items WHERE id=$1', [ids.batter])).rows[0].a);
    expect(avg).toBeCloseTo((20 * 40 + 45 * 43.1556) / 65, 3);                       // weighted average with the existing stock
    const d = (await api().get(`/production/${r.body.id}`).set(as(t.mgr))).body;
    expect(d.output.map((o: any) => o.base_qty).sort()).toEqual(['15.000', '30.000']);
    expect(d.consumption.find((c: any) => c.item === 'Packing Cover 500 g')).toMatchObject({ standard: '60.000', actual: '60.000' });
  });

  it('is idempotent and all-or-nothing', async () => {
    const body = produce(); const a = await api().post('/production').set(as(t.mgr)).send(body); const b = await api().post('/production').set(as(t.mgr)).send(body);
    expect(a.status).toBe(201); expect(b.body.duplicate).toBe(true); expect(b.body.id).toBe(a.body.id);
    expect(await stockAt(ids.fac, ids.rice)).toBe('430.000');   // 465 - 35, once
    await api().post(`/production/${a.body.id}/cancel`).set(as(t.mgr)).send({ reason: 'test cleanup' });
    const n = (await t.db.query('SELECT count(*)::int n FROM production_batches')).rows[0].n;
    const big = await api().post('/production').set(as(t.mgr)).send(produce({ scale: '1000' }));
    expect(big.status).toBe(409);
    expect((await t.db.query('SELECT count(*)::int n FROM production_batches')).rows[0].n).toBe(n);
    expect(await stockAt(ids.fac, ids.rice)).toBe('465.000');
  });

  it('records actual vs standard use, and cancel restores stock', async () => {
    const r = await api().post('/production').set(as(t.mgr)).send(produce({ output: [{ packId: ids.b1, packs: '40' }], actual: [{ itemId: ids.rice, qty: '36' }] }));
    expect(r.status).toBe(201);
    const d = (await api().get(`/production/${r.body.id}`).set(as(t.mgr))).body; const rc = d.consumption.find((c: any) => c.item === 'Raw Rice');
    expect(rc).toMatchObject({ standard: '35.000', actual: '36.000', variance: '1.000', variance_pct: '2.86' });
    expect(await stockAt(ids.fac, ids.rice)).toBe('429.000');
    expect((await api().post(`/production/${r.body.id}/cancel`).set(as(t.mgr)).send({ reason: 'wrong count' })).status).toBe(201);
    expect(await stockAt(ids.fac, ids.rice)).toBe('465.000');
    expect((await api().post(`/production/${r.body.id}/cancel`).set(as(t.mgr)).send({ reason: 'again' })).status).toBe(400);
  });

  it('cannot cancel a batch whose finished stock has already left', async () => {
    const r = await api().post('/production').set(as(t.mgr)).send(produce({ output: [{ packId: ids.b1, packs: '20' }] }));
    const fb = (await api().get(`/production/${r.body.id}`).set(as(t.mgr))).body.finished_batch_id;
    await api().post('/stock/adjustments').set(as(t.admin)).send({ locationId: ids.fac, itemId: ids.batter, qtyDelta: '-20', reason: 'DAMAGE', note: 'spoiled', batchId: fb });
    const c = await api().post(`/production/${r.body.id}/cancel`).set(as(t.mgr)).send({ reason: 'oops' });
    expect(c.status).toBe(409); expect(c.body.message).toMatch(/already moved/);
    expect(await stockAt(ids.fac, ids.rice)).toBe('430.000');   // nothing was half-reversed
  });

  it('a changed recipe becomes a new version; the old one stops being used', async () => {
    const v2 = await api().post('/recipes').set(as(t.mgr)).send(recipe()); expect(v2.body.version).toBe(2);
    expect((await api().get('/recipes').set(as(t.mgr))).body).toHaveLength(1);
    expect((await api().get('/recipes?all=true').set(as(t.mgr))).body).toHaveLength(2);
    expect((await api().post('/production').set(as(t.mgr)).send(produce())).status).toBe(404);   // v1 id
  });
});

describe('Phase 3 — returns, credit notes, settlement, trip close, expiry', () => {
  it('sets up a trip and a driver sale', async () => {
    const areas = (await api().get('/areas').set(as(t.admin))).body; const a1 = areas.find((a: any) => a.name === 'Area 1').id;
    const cust = (await api().get('/customers').set(as(t.admin))).body.find((c: any) => c.area_id === a1 && c.type === 'SHOP'); ids.cust = cust.id;
    const tr = await api().post('/trips').set(as(t.mgr)).send({ driverId: ids.driver, tripDate: ids.today, vehicleLocationId: ids.veh, sourceLocationId: ids.wh, areaIds: [a1] }); ids.trip = tr.body.id;
    expect((await api().post(`/trips/${ids.trip}/load`).set(as(t.mgr)).send({ lines: [{ itemId: ids.batter, qty: '12' }, { itemId: ids.flour, qty: '50' }] })).status).toBe(201);
    expect((await api().post(`/driver/trips/${ids.trip}/start`).set(as(t.drv))).status).toBe(201);
    const s = await sync(t.drv, { sales: [{ clientTxnId: randomUUID(), tripId: ids.trip, customerId: ids.cust, lines: [{ packId: ids.b1, qty: 3 }, { packId: ids.rl, qty: '2.5' }], payment: { amount: '100', mode: 'CASH' } }] });
    expect(s.body.results[0]).toMatchObject({ status: 'OK', grandTotal: '285.00' }); ids.inv = s.body.results[0].id;
    const lines = (await api().get(`/driver/invoices/${ids.inv}`).set(as(t.drv))).body.lines;
    ids.lBatter = lines.find((l: any) => l.item === 'Idli/Dosa Batter').id; ids.lRice = lines.find((l: any) => l.item === 'Rice Flour').id;
    expect(await bal(ids.cust)).toBe('185.00');
  });

  it('driver records a return: goods go to INSPECTION (not sellable stock); price comes from the invoice', async () => {
    const body = ret([{ invoiceLineId: ids.lBatter, qty: '1' }]); const r = await sync(t.drv, { returns: [body] });
    expect(r.body.results[0]).toMatchObject({ status: 'OK', proposedCredit: '55.00' }); ids.ret1 = r.body.results[0].id;
    expect(await stockAt(ids.insp, ids.batter, 'BT-RET')).toBe('1.000');
    expect(await stockAt(ids.veh, ids.batter)).toBe('9.000');                      // the vehicle still shows 12 - 3 sold
    expect((await sync(t.drv, { returns: [body] })).body.results[0].status).toBe('DUPLICATE');
    expect(await stockAt(ids.insp, ids.batter, 'BT-RET')).toBe('1.000');
  });

  it('cannot return more than was sold (across several returns); drivers cannot invent stock or use others\' trips', async () => {
    const over = await sync(t.drv, { returns: [ret([{ invoiceLineId: ids.lBatter, qty: '3' }])] });
    expect(over.body.results[0].status).toBe('REJECTED'); expect(over.body.results[0].error).toMatch(/only 3.* sold/);
    const ok = await sync(t.drv, { returns: [ret([{ invoiceLineId: ids.lBatter, qty: '2' }], { returnType: 'UNSOLD' })] });
    expect(ok.body.results[0]).toMatchObject({ status: 'OK', proposedCredit: '110.00' }); ids.ret2 = ok.body.results[0].id;
    expect((await sync(t.drv, { returns: [ret([{ invoiceLineId: ids.lBatter, qty: '0.5' }])] })).body.results[0].status).toBe('REJECTED');   // 3 of 3 already returned
    const stockOnly = await sync(t.drv, { returns: [ret([{ itemId: ids.batter, batchId: (await t.db.query(`SELECT id FROM batches WHERE batch_no='BT-RET'`)).rows[0].id, qtyBase: '5' }])] });
    expect(stockOnly.body.results[0].status).toBe('REJECTED');
    const other = await sync(t.drv2, { returns: [ret([{ invoiceLineId: ids.lRice, qty: '1' }])] });
    expect(other.body.results[0].status).toBe('REJECTED');
    expect(await stockAt(ids.insp, ids.batter)).toBe('3.000');
  });

  it('visibility: driver sees own returns only and no office return screens', async () => {
    expect((await api().get('/driver/returns').set(as(t.drv))).body).toHaveLength(2);
    expect((await api().get('/driver/returns').set(as(t.drv2))).body).toHaveLength(0);
    expect((await api().get('/returns').set(as(t.drv))).status).toBe(403);
  });

  it('inspection: every line needs a decision; credit can only be lowered; classification moves the stock', async () => {
    const d1 = (await api().get(`/returns/${ids.ret1}`).set(as(t.mgr))).body; const l1 = d1.lines[0].id;
    expect((await api().post(`/returns/${ids.ret1}/inspect`).set(as(t.mgr)).send({ lines: [{ lineId: randomUUID(), condition: 'DAMAGED' }] })).status).toBe(400);
    expect((await api().post(`/returns/${ids.ret1}/inspect`).set(as(t.mgr)).send({ lines: [{ lineId: l1, condition: 'DAMAGED', credit: '60' }] })).status).toBe(400);   // above what was paid
    const a = await api().post(`/returns/${ids.ret1}/inspect`).set(as(t.mgr)).send({ lines: [{ lineId: l1, condition: 'DAMAGED' }] });
    expect(a.status).toBe(201); expect(a.body.creditAmount).toBe('55.00');
    expect(await stockAt(ids.dmg, ids.batter)).toBe('1.000'); expect(await stockAt(ids.insp, ids.batter)).toBe('2.000');
    expect(await bal(ids.cust)).toBe('130.00');
    const l2 = (await api().get(`/returns/${ids.ret2}`).set(as(t.mgr))).body.lines[0].id;
    const b = await api().post(`/returns/${ids.ret2}/inspect`).set(as(t.mgr)).send({ lines: [{ lineId: l2, condition: 'SALEABLE', credit: '100' }] });
    expect(b.body.creditAmount).toBe('100.00');
    expect(await stockAt(ids.wh, ids.batter, 'BT-RET')).toBe('10.000');         // 8 left after loading 12, plus 2 back
    expect(await stockAt(ids.insp, ids.batter)).toBe('0.000');
    expect(await bal(ids.cust)).toBe('30.00');
    expect((await api().post(`/returns/${ids.ret1}/inspect`).set(as(t.mgr)).send({ lines: [{ lineId: l1, condition: 'SALEABLE' }] })).status).toBe(409);
    expect((await api().post(`/returns/${ids.ret1}/cancel`).set(as(t.mgr)).send({ reason: 'x' })).status).toBe(409);
  });

  it('credit notes reduce the invoice balance and are not cash', async () => {
    const inv = (await t.db.query('SELECT paid_amount::text p, payment_status s FROM invoices WHERE id=$1', [ids.inv])).rows[0];
    expect(inv).toEqual({ p: '255.00', s: 'PARTIAL' });                              // 100 cash + 55 + 100 credit notes
    const cn = (await t.db.query(`SELECT receipt_no, mode, amount::text FROM customer_payments WHERE mode='CREDIT_NOTE' ORDER BY receipt_no`)).rows;
    expect(cn.map((x: any) => x.amount)).toEqual(['55.00', '100.00']); expect(cn[0].receipt_no).toMatch(/^CN-\d{4}-000001$/);
  });

  it('a pending return can be cancelled (intake reversed); office can book stock-only returns with no credit', async () => {
    const c = await api().post('/returns').set(as(t.mgr)).send(ret([{ invoiceLineId: ids.lRice, qty: '1' }], { tripId: undefined }));
    expect(c.status).toBe(201); expect(c.body.proposedCredit).toBe('48.00');
    expect(await stockAt(ids.insp, ids.flour)).toBe('1.000');
    expect((await api().post(`/returns/${c.body.id}/cancel`).set(as(t.mgr)).send({ reason: 'customer kept it' })).status).toBe(201);
    expect(await stockAt(ids.insp, ids.flour)).toBe('0.000');
    expect((await api().post(`/returns/${c.body.id}/inspect`).set(as(t.mgr)).send({ lines: [{ lineId: randomUUID(), condition: 'DAMAGED' }] })).status).toBe(409);
    const s = await api().post('/returns').set(as(t.mgr)).send({ clientTxnId: randomUUID(), customerId: ids.cust, returnType: 'EXPIRED', lines: [{ itemId: ids.flour, qtyBase: '2' }] });
    expect(s.body.proposedCredit).toBe('0.00');
    const ln = (await api().get(`/returns/${s.body.id}`).set(as(t.mgr))).body.lines[0].id;
    const i = await api().post(`/returns/${s.body.id}/inspect`).set(as(t.mgr)).send({ lines: [{ lineId: ln, condition: 'EXPIRED' }] });
    expect(i.body.creditAmount).toBe('0.00'); expect(await stockAt(ids.exp, ids.flour)).toBe('2.000');
    expect(await bal(ids.cust)).toBe('30.00');                                       // no credit note
  });

  it('cash settlement: expected comes from receipts, shortage needs a note, one live settlement per day, only admin voids', async () => {
    const exp = await api().get('/settlements/expected').query({ driverId: ids.driver, date: ids.today }).set(as(t.mgr));
    expect(exp.body.expected).toMatchObject({ cash: '100.00', upi: '0.00' });          // credit notes are not cash
    const sum = (await api().get('/driver/summary').set(as(t.drv))).body; expect(sum.collected.cash).toBe('100.00'); expect(sum.settlement).toBeNull();
    const body = { driverId: ids.driver, settleDate: ids.today, cashHanded: '90' };
    expect((await api().post('/settlements').set(as(t.mgr)).send(body)).status).toBe(400);
    const s = await api().post('/settlements').set(as(t.mgr)).send({ ...body, notes: 'fuel paid from cash' });
    expect(s.status).toBe(201); expect(s.body).toMatchObject({ expectedCash: '100.00', difference: '-10.00' });
    expect((await api().post('/settlements').set(as(t.mgr)).send({ ...body, notes: 'again' })).status).toBe(409);
    expect((await api().post('/settlements').set(as(t.mgr)).send({ ...body, settleDate: '2999-01-01', notes: 'x' })).status).toBe(400);
    expect((await api().get('/settlements/balances').set(as(t.mgr))).body.find((b: any) => b.driver_id === ids.driver).net_difference).toBe('-10.00');
    expect((await api().get('/driver/summary').set(as(t.drv))).body.settlement.difference).toBe('-10.00');
    expect((await api().post(`/settlements/${s.body.id}/void`).set(as(t.mgr)).send({ reason: 'miscount' })).status).toBe(403);
    expect((await api().post(`/settlements/${s.body.id}/void`).set(as(t.admin)).send({ reason: 'miscount' })).status).toBe(201);
    const ok = await api().post('/settlements').set(as(t.mgr)).send({ ...body, cashHanded: '100' });
    expect(ok.status).toBe(201); expect(ok.body.difference).toBe('0.00');
    expect((await api().get('/settlements/balances').set(as(t.mgr))).body.find((b: any) => b.driver_id === ids.driver).net_difference).toBe('0.00');
    expect((await api().get('/settlements/balances').set(as(t.drv))).status).toBe(403);
  });

  it('closing a trip with a physical count writes the shortage off to Wastage and shows it in the reconciliation', async () => {
    const wh = ids.wh;
    expect((await api().post(`/trips/${ids.trip}/close`).set(as(t.mgr)).send({ unloadToLocationId: wh, counts: [{ itemId: ids.batter, qty: '20' }, { itemId: ids.flour, qty: '47.5' }] })).status).toBe(409);   // more than the ledger
    expect((await api().post(`/trips/${ids.trip}/close`).set(as(t.mgr)).send({ unloadToLocationId: wh, counts: [{ itemId: ids.batter, qty: '8' }] })).status).toBe(400);   // a count is missing
    expect((await api().get(`/trips/${ids.trip}`).set(as(t.mgr))).body.status).toBe('IN_PROGRESS');   // failed attempts left it open
    const c = await api().post(`/trips/${ids.trip}/close`).set(as(t.mgr)).send({ unloadToLocationId: wh, counts: [{ itemId: ids.batter, qty: '8' }, { itemId: ids.flour, qty: '47.5' }] });
    expect(c.status).toBe(201); expect(c.body.shortages).toEqual([expect.objectContaining({ item: 'Idli/Dosa Batter', qty: '1.000' })]);
    expect(await stockAt(ids.waste, ids.batter)).toBe('1.000'); expect(await stockAt(ids.veh, ids.batter)).toBe('0.000'); expect(await stockAt(ids.veh, ids.flour)).toBe('0.000');
    const rec = (await api().get(`/trips/${ids.trip}`).set(as(t.mgr))).body.reconciliation.find((r: any) => r.item === 'Idli/Dosa Batter');
    expect(rec).toMatchObject({ loaded: '12.000', sold: '3.000', lost: '1.000', closing: '0.000' });
    const late = await sync(t.drv, { returns: [ret([{ invoiceLineId: ids.lRice, qty: '1' }])] });
    expect(late.body.results[0].status).toBe('REJECTED'); expect(late.body.results[0].error).toMatch(/COMPLETED|not found/);
  });

  it('expiry: report lists expired and near-expiry stock; sweep moves expired stock out of sellable locations once', async () => {
    const rep = (await api().get('/stock/expiry?days=5').set(as(t.mgr))).body;
    expect(rep.find((r: any) => r.batch_no === 'CH-OLD')).toMatchObject({ status: 'EXPIRED', location_type: 'WAREHOUSE', qty: '10.000' });
    expect(rep.find((r: any) => r.item === 'Idli/Dosa Batter' && r.location_type === 'FACTORY')).toMatchObject({ status: 'NEAR_EXPIRY' });
    expect(rep.find((r: any) => r.batch_no === 'BT-RET')).toBeUndefined();            // expires in 2099
    expect((await api().post('/stock/expiry/sweep').set(as(t.drv))).status).toBe(403);
    const sw = await api().post('/stock/expiry/sweep').set(as(t.mgr)); expect(sw.status).toBe(201);
    expect(sw.body.moved.map((m: any) => m.batchNo)).toContain('CH-OLD');
    expect(await stockAt(ids.wh, ids.chap)).toBe('0.000'); expect(await stockAt(ids.exp, ids.chap, 'CH-OLD')).toBe('10.000');
    expect((await api().post('/stock/expiry/sweep').set(as(t.mgr))).body.count).toBe(0);
  });

  it('after everything, the stock cache equals the ledger and ledgers stay append-only', async () => {
    expect((await api().get('/stock/reconcile').set(as(t.admin))).body).toEqual([]);
    await expect(t.db.query('UPDATE party_ledger SET credit=0')).rejects.toThrow(/append-only/);
  });
});
