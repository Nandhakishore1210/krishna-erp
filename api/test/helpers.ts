import { Client } from 'pg';
import request from 'supertest';
import { openSync, closeSync, unlinkSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

/** Roles are cluster-wide: parallel test files migrating at once collide on erp_app. Serialise just that step across processes. */
async function withMigrationLock<T>(fn: () => Promise<T>): Promise<T> {
  const lock = join(tmpdir(), 'erp-test-migrate.lock'); let fd = -1;
  for (let i = 0; fd < 0; i++) {
    try { fd = openSync(lock, 'wx'); } catch (e: any) {
      if (e.code !== 'EEXIST' || i > 600) throw e;
      try { if (Date.now() - statSync(lock).mtimeMs > 120_000) unlinkSync(lock); } catch { /* raced with the holder */ }
      await new Promise(r => setTimeout(r, 100));
    }
  }
  try { return await fn(); } finally { closeSync(fd); try { unlinkSync(lock); } catch { /* already gone */ } }
}

export const PORT = 54329, APP_PW = 'test-app-pw-1';
export const PW = { admin: 'Adm!n-pass-123', manager: 'Mgr!pass-12345', driver1: 'Drv!pass-12345', driver2: 'Drv2!pass-1234' };
let n = 0;

/** A fresh database per test file (migrated + seeded), the real app wired to it as the non-superuser role. */
export async function boot() {
  const name = `erp_t${process.pid}_${Date.now()}_${n++}`;
  const root = new Client({ connectionString: `postgres://postgres:pgsuper@localhost:${PORT}/postgres` }); await root.connect();
  await root.query(`CREATE DATABASE ${name}`); await root.end();
  const adminUrl = `postgres://postgres:pgsuper@localhost:${PORT}/${name}`;
  Object.assign(process.env, { DATABASE_URL: `postgres://erp_app:${APP_PW}@localhost:${PORT}/${name}`, JWT_ACCESS_SECRET: 'x'.repeat(48), NODE_ENV: 'test', CORS_ORIGINS: 'http://localhost:3000', RATE_LOGIN_PER_MIN: '1000', RATE_GLOBAL_PER_MIN: '100000' });
  const { runMigrations } = await import('../scripts/migrate'); await withMigrationLock(() => runMigrations(adminUrl, APP_PW));
  const { seed } = await import('../scripts/seed'); const r = await seed(adminUrl, { adminPhone: '9000000001', passwords: PW });
  const { createApp } = await import('../src/bootstrap'); const app = await createApp(); await app.init();
  const http = app.getHttpServer(); const db = new Client({ connectionString: adminUrl }); await db.connect();
  const api = () => request(http);
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const login = async (phone: string, password: string) => (await api().post('/auth/login').send({ phone, password })).body.accessToken as string;
  const tokens = { admin: await login('9000000001', PW.admin), mgr: await login('9000000002', PW.manager), drv: await login('9000000003', PW.driver1), drv2: await login('9000000004', PW.driver2) };
  return { api, as, db, app, businessId: r.businessId as string, login, ...tokens, close: async () => { await app.close(); await db.end(); } };
}
