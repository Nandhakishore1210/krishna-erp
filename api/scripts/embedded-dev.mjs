// Zero-setup local run: starts a private PostgreSQL (data in api/.devdb), applies migrations, seeds on first run, serves the API on :4000.
// Usage: npm run dev:embedded      (delete api/.devdb to start from scratch)
import EmbeddedPostgres from 'embedded-postgres';
import { createRequire } from 'module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { randomBytes } from 'crypto';
import { join, resolve } from 'path';

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, '..');
const dir = join(root, '.devdb'); const secretsFile = join(root, '.devdb-secrets.json'); const PORT = 54330;
const first = !existsSync(join(dir, 'PG_VERSION'));
if (first) { mkdirSync(dir, { recursive: true }); writeFileSync(secretsFile, JSON.stringify({ app: randomBytes(18).toString('hex'), jwt: randomBytes(48).toString('hex') }), { mode: 0o600 }); }
const sec = JSON.parse(readFileSync(secretsFile, 'utf8'));

const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'dev-only-superuser', port: PORT, persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'] });
if (first) await pg.initialise();
await pg.start();
if (first) await pg.createDatabase('fooderp');
const adminUrl = `postgres://postgres:dev-only-superuser@localhost:${PORT}/fooderp`;
const { runMigrations } = require('../dist/scripts/migrate');
await runMigrations(adminUrl, sec.app);
const { seed } = require('../dist/scripts/seed');
const r = await seed(adminUrl, { adminPhone: process.env.ADMIN_PHONE ?? '9000000001', businessName: process.env.BUSINESS_NAME ?? 'My Food Business', minimal: process.env.DEMO_DATA !== 'true' });
if (!r.skipped) {
  console.log('\n=== First run: demo logins (shown once — save them) ===');
  for (const [k, v] of Object.entries(r.credentials)) console.log(`  ${k.padEnd(8)} ${v}`);
  if (process.env.DEMO_DATA === 'true') console.log('  phones: admin 9000000001, manager 9000000002, driver1 9000000003, driver2 9000000004');
}
Object.assign(process.env, { DATABASE_URL: `postgres://erp_app:${sec.app}@localhost:${PORT}/fooderp`, JWT_ACCESS_SECRET: sec.jwt, NODE_ENV: process.env.NODE_ENV ?? 'development' });
const { createApp } = require('../dist/src/bootstrap');
const app = await createApp(); const port = Number(process.env.PORT ?? 4000);
await app.listen(port); console.log(`API ready on http://localhost:${port}   (Ctrl+C to stop)`);
const stop = async () => { await app.close(); await pg.stop(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
