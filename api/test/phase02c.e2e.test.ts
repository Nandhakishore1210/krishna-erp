import { boot } from './helpers';

let t: Awaited<ReturnType<typeof boot>>;
const api = () => t.api(); const as = (x: string) => t.as(x);
const ids: Record<string, string> = {}; const tok: Record<string, string> = {};
const day = async (offset: number) => (await t.db.query(`SELECT (biz_today() + $1::int)::text d`, [offset])).rows[0].d;
const mkManager = async (name: string, phone: string, codes: string[]) => {
  const r = (await api().post('/users').set(as(t.admin)).send({ name, phone, role: 'MANAGER' })).body;
  await api().put(`/users/${r.user.id}/permissions`).set(as(t.admin)).send({ codes });
  return { id: r.user.id as string, token: await t.login(phone, r.temporaryPassword) };
};
const vendor = (token: string, name = 'V' + Math.random()) => api().post('/vendors').set(as(token)).send({ name });
const cover = (token: string, body: any) => api().post('/delegations').set(as(token)).send(body);

beforeAll(async () => {
  t = await boot();
  ids.lender = (await t.db.query(`SELECT id FROM users WHERE phone='9000000002'`)).rows[0].id;   // seeded manager: has purchase.manage, trips.manage…
  // the lender also holds users.manage, which must never be lent
  const cur = (await api().get('/users').set(as(t.admin))).body.find((u: any) => u.id === ids.lender).permissions;
  await api().put(`/users/${ids.lender}/permissions`).set(as(t.admin)).send({ codes: [...cur, 'users.manage'] });
  const s = await mkManager('Saranya', '9876543210', ['customers.manage', 'sales.bill', 'payments.collect']); ids.cover = s.id; tok.cover = s.token;
  const c = await mkManager('Third', '9876543211', ['customers.manage']); ids.third = c.id; tok.third = c.token;
});
afterAll(async () => { await t.close(); });

describe('Phase 2c — absence cover', () => {
  it('without cover the sub-manager lacks the manager\'s permissions', async () => {
    expect((await vendor(tok.cover)).status).toBe(403);
    expect((await api().get('/users').set(as(tok.cover))).status).toBe(403);
  });

  it('only the absent manager (or admin) can mark absence; validation is enforced', async () => {
    const today = await day(0), tomorrow = await day(1);
    expect((await cover(t.admin, { fromUserId: ids.lender, toUserId: ids.lender, startDate: today, endDate: tomorrow })).status).toBe(400);   // self-cover
    expect((await cover(tok.cover, { fromUserId: ids.lender, toUserId: ids.cover, startDate: today, endDate: tomorrow })).status).toBe(403);   // cannot grant yourself power by naming someone else absent
    expect((await cover(tok.third, { fromUserId: ids.lender, toUserId: ids.third, startDate: today, endDate: tomorrow })).status).toBe(403);   // someone else's absence
    expect((await cover(t.mgr, { toUserId: ids.cover, startDate: await day(-1), endDate: today })).status).toBe(400);                          // backdated by a manager
    expect((await cover(t.mgr, { toUserId: ids.cover, startDate: tomorrow, endDate: today })).status).toBe(400);                               // end before start
    expect((await cover(t.mgr, { toUserId: ids.cover, startDate: today, endDate: await day(40) })).status).toBe(400);                          // too long
    const drv = (await t.db.query(`SELECT id FROM users WHERE phone='9000000003'`)).rows[0].id;
    expect((await cover(t.mgr, { toUserId: drv, startDate: today, endDate: today })).status).toBe(400);                                        // driver cannot cover
    expect((await cover(t.drv, { toUserId: ids.cover, startDate: today, endDate: today })).status).toBe(403);
  });

  it('upcoming and past cover give nothing', async () => {
    expect((await cover(t.mgr, { toUserId: ids.cover, startDate: await day(2), endDate: await day(3) })).status).toBe(201);
    expect((await cover(t.admin, { fromUserId: ids.lender, toUserId: ids.cover, startDate: await day(-5), endDate: await day(-1) })).status).toBe(201);   // admin may backdate for records
    expect((await vendor(tok.cover)).status).toBe(403);
  });

  let active: string;
  it('during the marked days the cover inherits the permissions (never users.manage), and is shown as covering', async () => {
    const r = await cover(t.mgr, { toUserId: ids.cover, startDate: await day(0), endDate: await day(1), note: 'Away for a wedding' });
    expect(r.status).toBe(201); active = r.body.id;
    expect((await vendor(tok.cover, 'Cover Vendor')).status).toBe(201);
    expect((await api().get('/users').set(as(tok.cover))).status).toBe(403);
    const me = (await api().get('/auth/me').set(as(tok.cover))).body;
    expect(me.permissions).toEqual(expect.arrayContaining(['purchase.manage', 'trips.manage', 'customers.manage']));
    expect(me.permissions).not.toContain('users.manage');
    expect(me.cover).toEqual([expect.objectContaining({ name: expect.any(String) })]);
    expect((await vendor(tok.third)).status).toBe(403);               // other managers unaffected
  });

  it('"noted by": the action is recorded under the cover and stamped as done on the absent manager\'s behalf', async () => {
    const a = await t.db.query(`SELECT user_id, acting_for FROM audit_logs WHERE table_name='vendors' AND action='CREATE' ORDER BY id DESC LIMIT 1`);
    expect(a.rows[0].user_id).toBe(ids.cover); expect(a.rows[0].acting_for).toEqual([ids.lender]);
    const own = await t.db.query(`SELECT acting_for FROM audit_logs WHERE action='CREATE' AND table_name='users' ORDER BY id DESC LIMIT 1`);
    expect(own.rows[0].acting_for).toBeNull();
    const rep = await api().get(`/delegations/${active}/activity`).set(as(t.mgr));
    expect(rep.status).toBe(200); expect(rep.body.notedBy).toBe('Saranya');
    expect(rep.body.actions.some((x: any) => x.table_name === 'vendors' && x.action === 'CREATE')).toBe(true);
    expect((await api().get(`/delegations/${active}/activity`).set(as(tok.cover))).status).toBe(200);
    expect((await api().get(`/delegations/${active}/activity`).set(as(tok.third))).status).toBe(403);
    expect((await api().get(`/delegations/${active}/activity`).set(as(t.admin))).status).toBe(200);
  });

  it('cover is not chained: whoever the cover hands over to gets only the cover\'s own grants', async () => {
    expect((await cover(tok.cover, { toUserId: ids.third, startDate: await day(0), endDate: await day(0) })).status).toBe(201);
    expect((await vendor(tok.third)).status).toBe(403);
  });

  it('lists are scoped; only the absent manager or admin can end cover; ending is immediate', async () => {
    expect((await api().get('/delegations').set(as(tok.third))).body.every((d: any) => d.to_user_id === ids.third || d.from_user_id === ids.third)).toBe(true);
    expect((await api().post(`/delegations/${active}/revoke`).set(as(tok.cover))).status).toBe(403);
    expect((await api().post(`/delegations/${active}/revoke`).set(as(t.mgr))).status).toBe(201);
    expect((await vendor(tok.cover)).status).toBe(403);
    expect((await api().get('/delegations').set(as(t.admin))).body.find((d: any) => d.id === active).status).toBe('REVOKED');
  });

  it('cover stops when the absent manager is deactivated', async () => {
    expect((await cover(t.mgr, { toUserId: ids.cover, startDate: await day(0), endDate: await day(0) })).status).toBe(201);
    expect((await vendor(tok.cover)).status).toBe(201);
    await api().patch(`/users/${ids.lender}`).set(as(t.admin)).send({ isActive: false });
    expect((await vendor(tok.cover)).status).toBe(403);
  });
});
