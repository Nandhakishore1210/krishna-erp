import { randomUUID } from 'crypto';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { boot, PORT } from './helpers';
import { importShops } from '../scripts/import-shops';
import { backup, restoreCheck, prune } from '../scripts/backup';
import { loadInitialData } from '../scripts/initial-data';
import { readFileSync } from 'fs';
let cfg: any, escpos: any, receiptLines: any, normalisePhone: any;   // loaded after boot() has set the environment

let t: Awaited<ReturnType<typeof boot>>;
const api = () => t.api(); const as = (x: string) => t.as(x);
const ids: Record<string, any> = {};
const q = async (sql: string, p: any[] = []) => (await t.db.query(sql, p)).rows;
const url = () => `postgres://postgres:pgsuper@localhost:${PORT}/${(t.db as any).database}`;

beforeAll(async () => {
  t = await boot();
  cfg = require('../src/config').cfg; cfg.FEATURE_WHATSAPP = true; ({ escpos, receiptLines } = require('../src/print/print.controller')); ({ normalisePhone } = require('../src/import/import.controller'));
  await importShops(url(), [1, 2, 3].map(n => ({ no: n, area: 'Test Area', areaTa: 'சோதனை', shop: `Shop ${n}`, shopTa: `கடை ${n}` })), '4000', t.businessId);
  ids.shops = (await q(`SELECT id, source_ref FROM customers WHERE source_ref LIKE 'master-list:%' ORDER BY source_ref`)).map(r => r.id);
  const loc = (await api().get('/locations').set(as(t.admin))).body; ids.wh = loc.find((l: any) => l.type === 'WAREHOUSE').id;
  const rice = (await api().get('/items').set(as(t.admin))).body.find((i: any) => i.name === 'Rice Flour');
  ids.pack = rice.packs[0].id; ids.item = rice.id;
  await api().post('/stock/adjustments').set(as(t.admin)).send({ reason: 'OPENING', note: 'o', locationId: ids.wh, itemId: ids.item, qtyDelta: '100', unitCost: '30' });
});
afterAll(async () => { await t?.close(); });

describe('Phase 5 — customer import', () => {
  const imp = (rows: any[], dryRun = false, as_ = t?.admin) => api().post('/import/customers').set(as(as_ ?? t.admin)).send({ dryRun, rows });
  it('normalises Indian mobile numbers', () => {
    expect(['98765 43210', '+91 98765-43210', '09876543210', '919876543210', '12345', '5876543210', undefined].map(normalisePhone)).toEqual(['9876543210', '9876543210', '9876543210', '9876543210', null, null, null]);
  });
  it('needs the data.import permission', async () => {
    expect((await imp([{ sourceNo: 1, phone: '9876543210' }], true, t.mgr)).status).toBe(403);
    expect((await imp([{ sourceNo: 1, phone: '9876543210' }], true, t.drv)).status).toBe(403);
  });
  it('previews without saving, and refuses to commit when any row is bad', async () => {
    const rows = [{ sourceNo: 1, phone: '98765 43210', openingBalance: '1500' }, { sourceNo: 2, phone: '+91 98765-43211', creditLimit: '6000' }, { sourceNo: 3, phone: '12345' }, { sourceNo: 99 }, { name: 'Nobody' }, {}];
    const bad = await imp(rows, false); expect(bad.status).toBe(201);
    expect(bad.body.committed).toBe(false); expect(bad.body.summary.errors).toBe(4);
    expect(bad.body.rows.map((r: any) => r.status)).toEqual(['OK', 'OK', 'ERROR', 'ERROR', 'ERROR', 'ERROR']);
    expect((await q(`SELECT count(*)::int n FROM customers WHERE phone IS NOT NULL AND source_ref LIKE 'master-list:%'`))[0].n).toBe(0);   // all-or-nothing
    expect((await q(`SELECT count(*)::int n FROM party_ledger WHERE ref_type='OPENING'`))[0].n).toBe(0);
    const dry = await imp(rows.slice(0, 2), true); expect(dry.body).toMatchObject({ dryRun: true, committed: false, summary: { changed: 2, errors: 0 } });
    expect((await q(`SELECT count(*)::int n FROM customers WHERE phone='9876543210'`))[0].n).toBe(0);
  });
  it('commits a clean file, posts opening balances once, and is safe to repeat', async () => {
    await api().put(`/users/${(await q(`SELECT id FROM users WHERE phone='9000000002'`))[0].id}/permissions`).set(as(t.admin)).send({ codes: ['data.import', 'messages.send', 'sales.bill', 'customers.manage'] });
    const rows = [{ sourceNo: 1, phone: '98765 43210', openingBalance: '1500', whatsappOptIn: true }, { sourceNo: 2, phone: '+91 98765-43211', creditLimit: '6000' }];
    const ok = await imp(rows, false, t.mgr);
    expect(ok.status).toBe(400);   // manager lacks credit.override and the file sets a credit limit
    const ok2 = await imp(rows, false); expect(ok2.body).toMatchObject({ committed: true, summary: { changed: 2, errors: 0 } });
    expect((await q(`SELECT phone, credit_limit::text cl, whatsapp_opt_in w FROM customers WHERE id=$1`, [ids.shops[0]]))[0]).toEqual({ phone: '9876543210', cl: '4000.00', w: true });
    expect((await q(`SELECT credit_limit::text cl FROM customers WHERE id=$1`, [ids.shops[1]]))[0].cl).toBe('6000.00');
    expect((await q(`SELECT outstanding::text o FROM v_customer_outstanding WHERE customer_id=$1`, [ids.shops[0]]))[0].o).toBe('1500.00');
    const again = await imp(rows); expect(again.body.summary).toMatchObject({ changed: 0, unchanged: 2, errors: 0 });
    expect((await q(`SELECT outstanding::text o FROM v_customer_outstanding WHERE customer_id=$1`, [ids.shops[0]]))[0].o).toBe('1500.00');
    const diff = await imp([{ sourceNo: 1, openingBalance: '999' }]); expect(diff.body.rows[0].error).toMatch(/already set/);
    const dup = await imp([{ sourceNo: 3, phone: '9876543210' }]); expect(dup.body.rows[0].error).toMatch(/already belongs/);
    const twice = await imp([{ sourceNo: 3, phone: '9000012345' }, { sourceNo: 2, phone: '9000012345' }]); expect(twice.body.summary.errors).toBeGreaterThan(0);
    expect((await q(`SELECT count(*)::int n FROM audit_logs WHERE action='IMPORT' AND new_data ? 'changed'`))[0].n).toBe(2);   // real runs only, never previews
  });
});

describe('Phase 5 — thermal receipts', () => {
  it('builds width-safe ESC/POS receipts for 58 mm and 80 mm paper', async () => {
    const inv = await api().post('/invoices').set(as(t.admin)).send({ customerId: ids.shops[0], locationId: ids.wh, lines: [{ packId: ids.pack, qty: 2 }], payment: { amount: '10', mode: 'CASH' } });
    expect(inv.status).toBe(201); ids.inv = inv.body.id;
    for (const [paper, cols] of [['58', 32], ['80', 48], ['104', 64]] as const) {
      const r = await api().get(`/print/invoice/${ids.inv}?paper=${paper}`).set(as(t.admin)); expect(r.status).toBe(200);
      const lines = r.body.text.split('\n'); expect(Math.max(...lines.map((l: string) => l.length))).toBeLessThanOrEqual(cols);
      expect(r.body.text).toMatch(/TOTAL/); expect(r.body.text).toMatch(/B I L L/); expect(r.body.text).toMatch(/Balance due/); expect(r.body.text).toMatch(/Visit again/);
      const b = Buffer.from(r.body.base64, 'base64'); expect([...b.subarray(0, 2)]).toEqual([0x1b, 0x40]); expect(b.includes(Buffer.from([0x1d, 0x76, 0x30]))).toBe(true);   // logo raster present
       expect([...b.subarray(b.length - 4)]).toEqual([0x1d, 0x56, 0x42, 0x00]);
    }
    expect((await api().get(`/print/invoice/${ids.inv}?paper=70`).set(as(t.admin))).status).toBe(400);
    expect((await api().get(`/print/invoice/${randomUUID()}`).set(as(t.admin))).status).toBe(404);
    expect((await api().get(`/print/invoice/${ids.inv}`).set(as(t.drv))).status).toBe(404);   // not this driver's invoice: Row-Level Security hides it
  });
  it('replaces characters a thermal printer cannot print and wraps long names', () => {
    const lines = receiptLines({ business: 'Demo Foods ₹ தமிழ்', invoice_no: 'INV-1', invoice_date: '2026-01-01T00:00:00Z', customer: 'A very long customer name that must wrap onto lines', tax_total: '0', round_off: '0', subtotal: '10', grand_total: '10', paid_amount: '0',
      lines: [{ item: 'Supercalifragilisticexpialidocious-flour-pack-name', pack: '1 kg', qty_entered: '1', sold_price: '10', line_total: '10' }] }, 32);
    expect(Math.max(...lines.map((l: any) => l.t.length))).toBeLessThanOrEqual(32); expect(lines.map((l: any) => l.t).join('')).not.toMatch(/[^\x20-\x7e]/);
    expect(escpos(lines).length).toBeGreaterThan(50);
  });
});

describe('Phase 5 — WhatsApp', () => {
  it('is hidden (404) while the feature is switched off', async () => {
    cfg.FEATURE_WHATSAPP = false;
    try { expect([(await api().get('/messages').set(as(t.admin))).status, (await api().post(`/messages/invoice/${randomUUID()}`).set(as(t.admin))).status, (await api().post('/messages/flush').set(as(t.admin))).status]).toEqual([404, 404, 404]); } finally { cfg.FEATURE_WHATSAPP = true; }
  });
  const send = (id: string, who = t.admin) => api().post(`/messages/invoice/${id}`).set(as(who));
  afterEach(() => { cfg.WHATSAPP_TOKEN = undefined; cfg.WHATSAPP_PHONE_NUMBER_ID = undefined; jest.restoreAllMocks(); });
  it('requires consent and a phone number', async () => {
    expect((await send(ids.inv, t.drv)).status).toBe(403);
    await api().patch(`/customers/${ids.shops[0]}`).set(as(t.admin)).send({ whatsappOptIn: false });
    expect((await send(ids.inv)).status).toBe(400);
    await api().patch(`/customers/${ids.shops[0]}`).set(as(t.admin)).send({ whatsappOptIn: true });
    expect((await q(`SELECT whatsapp_opt_in_at IS NOT NULL ok FROM customers WHERE id=$1`, [ids.shops[0]]))[0].ok).toBe(true);
  });
  it('queues when WhatsApp is not configured and never queues twice', async () => {
    const r = await send(ids.inv); expect(r.status).toBe(201); expect(r.body).toMatchObject({ configured: false, result: { status: 'QUEUED' } });
    expect((await send(ids.inv)).status).toBe(409);
    expect((await api().post('/messages/flush').set(as(t.admin))).body).toEqual({ configured: false, results: [] });
    expect((await q(`SELECT status, params FROM message_outbox`))[0]).toMatchObject({ status: 'QUEUED', params: expect.arrayContaining(['Shop 1']) });
  });
  it('sends through the Cloud API, records failures, and retries', async () => {
    cfg.WHATSAPP_TOKEN = 'test-token'; cfg.WHATSAPP_PHONE_NUMBER_ID = '12345';
    const calls: any[] = []; let fail = true;
    jest.spyOn(globalThis, 'fetch').mockImplementation((async (u: any, init: any) => {
      calls.push({ u: String(u), headers: init.headers, body: JSON.parse(init.body) });
      return fail ? { ok: false, status: 400, json: async () => ({ error: { message: 'Template not approved' } }) } : { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.X' }] }) };
    }) as any);
    const f = await api().post('/messages/flush').set(as(t.admin)); expect(f.body.results[0]).toMatchObject({ status: 'FAILED', error: 'Template not approved' });
    expect(calls[0].u).toContain('/12345/messages'); expect(calls[0].body.to).toBe('919876543210'); expect(calls[0].body.template.name).toBe('invoice_receipt');
    expect(calls[0].body.template.components[0].parameters.map((p: any) => p.text)).toEqual(['Shop 1', expect.stringMatching(/^INV/), expect.any(String), expect.any(String)]);
    fail = false; const id = (await q(`SELECT id FROM message_outbox`))[0].id;
    expect((await api().post(`/messages/${id}/retry`).set(as(t.admin))).body.results[0]).toMatchObject({ status: 'SENT' });
    expect((await q(`SELECT status, provider_message_id p, attempts FROM message_outbox`))[0]).toEqual({ status: 'SENT', p: 'wamid.X', attempts: 1 });
    expect((await api().post(`/messages/${id}/retry`).set(as(t.admin))).status).toBe(409);   // only failed ones
    const n = calls.length; await api().post('/messages/flush').set(as(t.admin)); expect(calls.length).toBe(n);   // nothing left to send
    expect(JSON.stringify((await api().get('/messages').set(as(t.admin))).body)).not.toContain('test-token');
  });
});

const PG_BIN = process.env.PG_BIN ?? 'C:/Program Files/PostgreSQL/18/bin';
(existsSync(join(PG_BIN, 'pg_dump.exe')) || existsSync(join(PG_BIN, 'pg_dump')) ? describe : describe.skip)('Phase 5 — backups', () => {
  const dir = mkdtempSync(join(tmpdir(), 'erp-bak-'));
  beforeAll(() => { process.env.PG_BIN = PG_BIN; });
  it('writes a checksummed backup that restores into a scratch database with the ledger intact', async () => {
    const m = await backup({ url: url(), dir }); expect(m.encrypted).toBe(false); expect(m.sha256).toMatch(/^[0-9a-f]{64}$/);
    const r = await restoreCheck({ adminUrl: url(), file: m.file });
    expect(r.ok).toBe(true); expect(r.counts.customers).toBeGreaterThanOrEqual(3); expect(r.counts.invoices).toBeGreaterThanOrEqual(1); expect(r.counts.stock_movements).toBeGreaterThan(0);
    expect((await q(`SELECT count(*)::int n FROM pg_database WHERE datname LIKE 'restorecheck_%'`))[0].n).toBe(0);   // scratch database cleaned up
  }, 120000);
  it('encrypts, detects a wrong passphrase, and detects tampering', async () => {
    const m = await backup({ url: url(), dir, passphrase: 'correct horse battery staple' }); expect(m.file.endsWith('.enc')).toBe(true);
    expect((await restoreCheck({ adminUrl: url(), file: m.file, passphrase: 'correct horse battery staple' })).ok).toBe(true);
    await expect(restoreCheck({ adminUrl: url(), file: m.file, passphrase: 'wrong' })).rejects.toThrow();
    await expect(restoreCheck({ adminUrl: url(), file: m.file })).rejects.toThrow(/passphrase/i);
    appendFileSync(m.file, 'x'); await expect(restoreCheck({ adminUrl: url(), file: m.file, passphrase: 'correct horse battery staple' })).rejects.toThrow(/Checksum/);
  }, 120000);
  it('prunes old backups but keeps the newest and one per month', () => {
    const d2 = mkdtempSync(join(tmpdir(), 'erp-prune-'));
    const names = ['20260101-010000', '20260102-010000', '20260201-010000', '20260202-010000', '20260301-010000', '20260302-010000', '20260303-010000'].map(s => `erp-x-${s}.dump`);
    names.forEach(n => { writeFileSync(join(d2, n), 'd'); writeFileSync(join(d2, n + '.json'), '{}'); });
    prune(d2, 2, 2);
    expect(readdirSync(d2).filter(f => f.endsWith('.dump')).sort()).toEqual(['erp-x-20260201-010000.dump', 'erp-x-20260301-010000.dump', 'erp-x-20260302-010000.dump', 'erp-x-20260303-010000.dump']);
  });

  it('initial data loads the business profile and the staff register, and is safe to repeat', async () => {
    const rd = (f: string) => JSON.parse(readFileSync(join(__dirname, '../../data', f), 'utf8'));
    const emps = rd('employees.json'), biz = rd('business.json');
    const r1 = await loadInitialData(url(), biz, emps, t.businessId);
    expect(r1.updatedBusiness).toBe(true);
    const total = async () => (await q(`SELECT count(*)::int n, coalesce(sum(monthly_salary),0)::text s FROM employees WHERE monthly_salary IS NOT NULL`))[0];
    const a = await total(); expect(a.s).toBe('148500.00');
    await q(`UPDATE employees SET monthly_salary=99999 WHERE name='Neelraj'`);
    const r2 = await loadInitialData(url(), biz, emps, t.businessId);
    expect(r2.addedEmployees).toBe(0);
    expect((await q(`SELECT monthly_salary::text m FROM employees WHERE name='Neelraj'`))[0].m).toBe('99999.00');   // never overwrites a set salary
    expect((await q(`SELECT count(*)::int n FROM employees WHERE name IN ('Palaniyamal','Megala') AND pay_type='DAILY'`))[0].n).toBe(2);
  });
});
