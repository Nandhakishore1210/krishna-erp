import { readFileSync } from 'fs';
import { resolve } from 'path';
import { boot, PORT } from './helpers';
import { importShops } from '../scripts/import-shops';

let t: Awaited<ReturnType<typeof boot>>;
const api = () => t.api(); const as = (x: string) => t.as(x);
const uid = async (phone: string) => (await t.db.query('SELECT id FROM users WHERE phone=$1', [phone])).rows[0].id;
beforeAll(async () => { t = await boot(); });
afterAll(async () => { await t.close(); });

describe('Phase 2b — user & permission administration', () => {
  let drv: { id: string; pw: string };

  it('admin creates a driver; one-time password works; password hash is never exposed', async () => {
    const r = await api().post('/users').set(as(t.admin)).send({ name: 'Ravi', phone: '9111111111', role: 'DRIVER' });
    expect(r.status).toBe(201);
    drv = { id: r.body.user.id, pw: r.body.temporaryPassword };
    expect(drv.pw.length).toBeGreaterThanOrEqual(12);
    expect(JSON.stringify(r.body)).not.toMatch(/password_hash|argon2/);
    expect((await api().post('/auth/login').send({ phone: '9111111111', password: drv.pw })).status).toBe(200);
    const list = await api().get('/users').set(as(t.admin));
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toMatch(/password_hash|argon2/);
    const audit = await t.db.query(`SELECT new_data::text d FROM audit_logs WHERE table_name='users' AND action='CREATE'`);
    expect(audit.rows.map((x: any) => x.d).join()).not.toMatch(/argon2|password/);
  });

  it('rejects duplicate phones and bad input', async () => {
    expect((await api().post('/users').set(as(t.admin)).send({ name: 'Dup', phone: '9111111111', role: 'DRIVER' })).status).toBeGreaterThanOrEqual(400);
    expect((await api().post('/users').set(as(t.admin)).send({ name: 'X', phone: 'abc', role: 'DRIVER' })).status).toBe(400);
    expect((await api().post('/users').set(as(t.admin)).send({ name: 'X', phone: '9222222222', role: 'DRIVER', isActive: false })).status).toBe(400);
  });

  it('a manager without users.manage, and drivers, are denied', async () => {
    expect((await api().get('/users').set(as(t.mgr))).status).toBe(403);
    expect((await api().get('/users').set(as(t.drv))).status).toBe(403);
    expect((await api().post('/users').set(as(t.mgr)).send({ name: 'Z', phone: '9333333333', role: 'DRIVER' })).status).toBe(403);
  });

  it('admin grants users.manage; the manager may handle drivers only and cannot change permissions', async () => {
    const mgrId = await uid('9000000002');
    const cur = (await api().get('/users').set(as(t.admin))).body.find((u: any) => u.id === mgrId).permissions;
    const g = await api().put(`/users/${mgrId}/permissions`).set(as(t.admin)).send({ codes: [...cur, 'users.manage'] });
    expect(g.status).toBe(200);
    expect((await api().post('/users').set(as(t.mgr)).send({ name: 'Mani', phone: '9444444444', role: 'DRIVER' })).status).toBe(201);
    expect((await api().post('/users').set(as(t.mgr)).send({ name: 'Boss', phone: '9555555555', role: 'MANAGER' })).status).toBe(403);
    expect((await api().post('/users').set(as(t.mgr)).send({ name: 'Boss', phone: '9555555556', role: 'ADMIN' })).status).toBe(403);
    expect((await api().put(`/users/${mgrId}/permissions`).set(as(t.mgr)).send({ codes: ['users.manage', 'stock.adjust'] })).status).toBe(403);
    expect((await api().post(`/users/${await uid('9000000001')}/reset-password`).set(as(t.mgr))).status).toBe(403);
    expect((await api().patch(`/users/${await uid('9000000001')}`).set(as(t.mgr)).send({ isActive: false })).status).toBe(403);
  });

  it('permission set is replaced (including removal), validated, and manager-only', async () => {
    const mgrId = await uid('9000000002');
    expect((await api().put(`/users/${mgrId}/permissions`).set(as(t.admin)).send({ codes: ['nope.code'] })).status).toBe(400);
    expect((await api().put(`/users/${drv.id}/permissions`).set(as(t.admin)).send({ codes: ['sales.bill'] })).status).toBe(400);
    expect((await api().put(`/users/${mgrId}/permissions`).set(as(t.admin)).send({ codes: ['customers.manage'] })).status).toBe(200);
    const row = (await api().get('/users').set(as(t.admin))).body.find((u: any) => u.id === mgrId);
    expect(row.permissions).toEqual(['customers.manage']);
    // effect is immediate: users.manage was removed
    expect((await api().get('/users').set(as(t.mgr))).status).toBe(403);
    expect((await api().get('/users/permissions').set(as(t.admin))).body.length).toBeGreaterThan(5);
  });

  it('deactivation takes effect at once and blocks login; reactivation restores it', async () => {
    const tok = await t.login('9111111111', drv.pw);
    expect((await api().get('/auth/me').set(as(tok))).status).toBe(200);
    expect((await api().patch(`/users/${drv.id}`).set(as(t.admin)).send({ isActive: false })).status).toBe(200);
    expect((await api().get('/auth/me').set(as(tok))).status).toBe(401);
    expect((await api().post('/auth/login').send({ phone: '9111111111', password: drv.pw })).status).toBe(401);
    expect((await api().patch(`/users/${drv.id}`).set(as(t.admin)).send({ isActive: true })).status).toBe(200);
    expect((await api().post('/auth/login').send({ phone: '9111111111', password: drv.pw })).status).toBe(200);
  });

  it('an admin cannot deactivate or demote themself', async () => {
    const me = await uid('9000000001');
    expect((await api().patch(`/users/${me}`).set(as(t.admin)).send({ isActive: false })).status).toBe(400);
    expect((await api().patch(`/users/${me}`).set(as(t.admin)).send({ role: 'MANAGER' })).status).toBe(400);
  });

  it('role change revokes sessions and clears manager grants', async () => {
    const mgrId = await uid('9000000002');
    expect((await api().patch(`/users/${mgrId}`).set(as(t.admin)).send({ role: 'DRIVER' })).status).toBe(200);
    expect((await api().get('/auth/me').set(as(t.mgr))).status).toBe(401);
    expect((await t.db.query('SELECT count(*)::int n FROM user_permissions WHERE user_id=$1', [mgrId])).rows[0].n).toBe(0);
  });

  it('reset-password: old password and old sessions die, lock is cleared, new one works', async () => {
    const tok = await t.login('9111111111', drv.pw);
    for (let i = 0; i < 5; i++) await api().post('/auth/login').send({ phone: '9111111111', password: 'wrong-wrong-1' });
    expect((await api().post('/auth/login').send({ phone: '9111111111', password: drv.pw })).status).toBe(401);   // locked
    const r = await api().post(`/users/${drv.id}/reset-password`).set(as(t.admin));
    expect(r.status).toBe(201);
    expect((await api().get('/auth/me').set(as(tok))).status).toBe(401);
    expect((await api().post('/auth/login').send({ phone: '9111111111', password: drv.pw })).status).toBe(401);
    expect((await api().post('/auth/login').send({ phone: '9111111111', password: r.body.temporaryPassword })).status).toBe(200);
    drv.pw = r.body.temporaryPassword;
  });

  it('users change their own password (current one required, min length, sessions revoked)', async () => {
    const tok = await t.login('9111111111', drv.pw);
    expect((await api().post('/users/me/password').set(as(tok)).send({ currentPassword: 'wrong', newPassword: 'A-brand-new-pass-1' })).status).toBe(400);
    expect((await api().post('/users/me/password').set(as(tok)).send({ currentPassword: drv.pw, newPassword: 'short' })).status).toBe(400);
    expect((await api().post('/users/me/password').set(as(tok)).send({ currentPassword: drv.pw, newPassword: 'A-brand-new-pass-1' })).status).toBe(201);
    expect((await api().get('/auth/me').set(as(tok))).status).toBe(401);
    expect((await api().post('/auth/login').send({ phone: '9111111111', password: 'A-brand-new-pass-1' })).status).toBe(200);
  });

  it('tenant isolation: another business\'s users and permissions are invisible and untouchable', async () => {
    const b2 = (await t.db.query(`INSERT INTO businesses (name) VALUES ('Other Co') RETURNING id`)).rows[0].id;
    const u2 = (await t.db.query(`INSERT INTO users (business_id,name,phone,password_hash,role) VALUES ($1,'Eve','9888888888','x','MANAGER') RETURNING id`, [b2])).rows[0].id;
    await t.db.query(`INSERT INTO user_permissions VALUES ($1,'stock.adjust')`, [u2]);
    const list = (await api().get('/users').set(as(t.admin))).body;
    expect(list.find((u: any) => u.id === u2)).toBeUndefined();
    expect((await api().patch(`/users/${u2}`).set(as(t.admin)).send({ isActive: false })).status).toBe(404);
    expect((await api().put(`/users/${u2}/permissions`).set(as(t.admin)).send({ codes: [] })).status).toBe(404);
    expect((await api().post(`/users/${u2}/reset-password`).set(as(t.admin))).status).toBe(404);
    expect((await t.db.query('SELECT count(*)::int n FROM user_permissions WHERE user_id=$1', [u2])).rows[0].n).toBe(1);
  });
});

describe('Phase 2b — 210-shop master list import', () => {
  const rows = JSON.parse(readFileSync(resolve(__dirname, '../../data/shops.json'), 'utf8'));
  const url = () => `postgres://postgres:pgsuper@localhost:${PORT}/${(t.db as any).database}`;

  it('source data is complete: 210 rows, 45 areas, every row bilingual', () => {
    expect(rows).toHaveLength(210);
    expect(new Set(rows.map((r: any) => r.area)).size).toBe(45);
    expect(rows.every((r: any) => r.shop && /[\u0B80-\u0BFF]/.test(r.shopTa) && /[\u0B80-\u0BFF]/.test(r.areaTa))).toBe(true);
    expect(rows.map((r: any) => r.no)).toEqual(Array.from({ length: 210 }, (_, i) => i + 1));
  });

  it('imports 210 shops at a Rs 4,000 credit limit, once only', async () => {
    const r1 = await importShops(url(), rows, '4000', t.businessId);
    expect(r1).toEqual({ newAreas: 45, newShops: 210, skipped: 0 });
    const r2 = await importShops(url(), rows, '4000', t.businessId);
    expect(r2).toEqual({ newAreas: 0, newShops: 0, skipped: 210 });
    const q = (await t.db.query(`SELECT count(*)::int n, min(credit_limit)::text lo, max(credit_limit)::text hi FROM customers WHERE source_ref LIKE 'master-list:%'`)).rows[0];
    expect(q).toEqual({ n: 210, lo: '4000.00', hi: '4000.00' });
    expect((await t.db.query(`SELECT count(*)::int n FROM customers c JOIN areas a ON a.id=c.area_id WHERE a.name='Arumbavoor' AND c.source_ref LIKE 'master-list:%'`)).rows[0].n).toBe(17);
  });

  it('Tamil names round-trip and are searchable through the API; limit is enforced as data', async () => {
    const r = await api().get('/customers').query({ q: 'மளிகை' }).set(as(t.admin));
    expect(r.status).toBe(200);
    expect(r.body.some((c: any) => c.name === 'ARS Maligai' && c.name_ta === 'ஏஆர்எஸ் மளிகை' && c.credit_limit === '4000.00')).toBe(true);
    const one = (await t.db.query(`SELECT name, name_ta FROM customers WHERE source_ref='master-list:164'`)).rows[0];
    expect(one).toEqual({ name: 'Sotta Kadai', name_ta: 'சொட்ட கடை' });
  });
});

describe('Phase 2b — staff creation from the employee register', () => {
  it('creates manager / sub-manager / drivers with the right grants, skips a missing phone, is idempotent, and logs in', async () => {
    const { createStaff } = await import('../scripts/create-staff');
    const staff = JSON.parse(readFileSync(resolve(__dirname, '../../data/staff.json'), 'utf8'));
    staff.push({ name: 'Saranya Nophone', phone: null, role: 'MANAGER', permissions: [] });          // a register row without a number must be skipped, not guessed
    const url = `postgres://postgres:pgsuper@localhost:${PORT}/${(t.db as any).database}`;
    const r = await createStaff(url, staff, t.businessId);
    const withPhone = staff.filter((s: any) => s.phone).length;
    expect(r.created).toHaveLength(withPhone);
    expect(r.skipped.join()).toMatch(/Nophone/);
    const again = await createStaff(url, staff, t.businessId);
    expect(again.created).toHaveLength(0); expect(again.existing).toHaveLength(withPhone);
    const neel = r.created.find(x => x.name === 'Neelraj')!;
    const tok = await t.login(neel.phone, neel.password);
    const me = (await api().get('/auth/me').set(as(tok))).body;
    expect(me.role).toBe('MANAGER'); expect(me.permissions).toEqual(expect.arrayContaining(['sales.bill', 'trips.manage']));
    expect(me.permissions).not.toContain('users.manage'); expect(me.permissions).not.toContain('credit.override');
    const sur = r.created.find(x => x.name === 'Suresh')!;
    expect((await api().get('/auth/me').set(as(await t.login(sur.phone, sur.password)))).body.role).toBe('DRIVER');
  });
});
