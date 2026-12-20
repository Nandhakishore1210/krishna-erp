import 'dotenv/config';
import { createHash } from 'crypto';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';

/** Applies db/migrations/*.sql in order, once each, each in its own transaction. Refuses if an applied file was edited. */
export async function runMigrations(url: string, appPassword?: string) {
  // works from ts-node (api/scripts), compiled (api/dist/scripts) and Docker (/app/dist/scripts with /app/db)
  const dir = [join(__dirname, '..', '..', 'db', 'migrations'), join(__dirname, '..', '..', '..', 'db', 'migrations')].find(existsSync);
  if (!dir) throw new Error('db/migrations folder not found');
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    for (const f of readdirSync(dir).filter(x => x.endsWith('.sql')).sort()) {
      const sql = readFileSync(join(dir, f), 'utf8');
      const sum = createHash('sha256').update(sql).digest('hex');
      const done = (await c.query('SELECT checksum FROM schema_migrations WHERE name=$1', [f])).rows[0];
      if (done) { if (done.checksum !== sum) throw new Error(`Migration ${f} was modified after being applied`); continue; }
      await c.query('BEGIN');
      try { await c.query(sql); await c.query('INSERT INTO schema_migrations (name,checksum) VALUES ($1,$2)', [f, sum]); await c.query('COMMIT'); console.log('applied', f); }
      catch (e) { await c.query('ROLLBACK'); throw e; }
    }
    if (appPassword) {
      const { rows } = await c.query('SELECT format($1, $2::text) AS q', ['ALTER ROLE erp_app PASSWORD %L', appPassword]);
      await c.query(rows[0].q);
    }
  } finally { await c.end(); }
}

if (require.main === module) {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) { console.error('MIGRATION_DATABASE_URL is required'); process.exit(1); }
  runMigrations(url, process.env.ERP_APP_PASSWORD).then(() => console.log('migrations up to date')).catch(e => { console.error(e.message); process.exit(1); });
}
