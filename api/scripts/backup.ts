import 'dotenv/config';
import { spawn } from 'child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, openSync, readSync, closeSync } from 'fs';
import { join, resolve } from 'path';
import { pipeline } from 'stream/promises';
import { Client } from 'pg';

const MAGIC = Buffer.from('ERPB1');
export interface Manifest { file: string; bytes: number; sha256: string; createdAt: string; encrypted: boolean; database: string }

const bin = (name: string) => process.env.PG_BIN ? join(process.env.PG_BIN, name + (process.platform === 'win32' ? '.exe' : '')) : name;
function run(cmd: string, args: string[], url: string): Promise<void> {
  const u = new URL(url);   // the password goes in the environment, not on the command line where `ps` would show it
  return new Promise((ok, bad) => {
    const p = spawn(cmd, args, { env: { ...process.env, PGPASSWORD: decodeURIComponent(u.password) }, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; p.stderr.on('data', d => (err += d)); p.on('error', e => bad(new Error(`Cannot run ${cmd}: ${e.message}. Install the PostgreSQL client tools or set PG_BIN.`)));
    p.on('close', code => code === 0 ? ok() : bad(new Error(`${cmd} failed (${code}): ${err.trim().slice(-400)}`)));
  });
}
const sha = (f: string) => new Promise<string>((ok, bad) => { const h = createHash('sha256'); createReadStream(f).on('data', d => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', bad); });
const cnn = (url: string, db?: string) => { const u = new URL(url); if (db) u.pathname = '/' + db; return u.toString(); };

/** File layout: MAGIC | salt(16) | iv(12) | AES-256-GCM ciphertext | tag(16). The key comes from the passphrase via scrypt. */
async function encrypt(src: string, dst: string, pass: string) {
  const salt = randomBytes(16), iv = randomBytes(12), c = createCipheriv('aes-256-gcm', scryptSync(pass, salt, 32), iv);
  const out = createWriteStream(dst); out.write(Buffer.concat([MAGIC, salt, iv]));
  await pipeline(createReadStream(src), c, out, { end: false } as any);
  await new Promise<void>((ok, bad) => { out.write(c.getAuthTag(), e => e ? bad(e) : out.end(ok)); });
}
export async function decrypt(src: string, dst: string, pass: string) {
  const size = statSync(src).size; const fd = openSync(src, 'r'); const head = Buffer.alloc(33), tag = Buffer.alloc(16);
  readSync(fd, head, 0, 33, 0); readSync(fd, tag, 0, 16, size - 16); closeSync(fd);
  if (!head.subarray(0, 5).equals(MAGIC)) throw new Error('Not an encrypted ERP backup');
  const d = createDecipheriv('aes-256-gcm', scryptSync(pass, head.subarray(5, 21), 32), head.subarray(21, 33)); d.setAuthTag(tag);
  await pipeline(createReadStream(src, { start: 33, end: size - 17 }), d, createWriteStream(dst));   // GCM fails here if the passphrase is wrong or the file was altered
}

export async function backup(opts: { url: string; dir: string; passphrase?: string; keepDaily?: number; keepMonthly?: number }): Promise<Manifest> {
  mkdirSync(opts.dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
  const dbName = new URL(opts.url).pathname.slice(1); const base = join(opts.dir, `erp-${dbName}-${stamp}.dump`); const tmp = base + '.part';
  await run(bin('pg_dump'), ['-Fc', '--no-owner', '--no-privileges', '--lock-wait-timeout=30000', '-f', tmp, '-d', cnn(opts.url).replace(/:\/\/[^@]*@/, '://' + new URL(opts.url).username + '@')], opts.url);
  let final = base;
  if (opts.passphrase) { final = base + '.enc'; await encrypt(tmp, final + '.part', opts.passphrase); unlinkSync(tmp); renameSync(final + '.part', final); } else renameSync(tmp, final);
  const m: Manifest = { file: final, bytes: statSync(final).size, sha256: await sha(final), createdAt: new Date().toISOString(), encrypted: !!opts.passphrase, database: dbName };
  writeFileSync(final + '.json', JSON.stringify(m, null, 2));
  prune(opts.dir, opts.keepDaily ?? 14, opts.keepMonthly ?? 12);
  return m;
}

/** Keep the newest `daily` backups, plus the first backup of each of the last `monthly` months. Everything else is deleted. */
export function prune(dir: string, daily: number, monthly: number) {
  const files = readdirSync(dir).filter(f => /^erp-.*\.dump(\.enc)?$/.test(f)).sort().reverse(); const keep = new Set(files.slice(0, daily)); const months = new Map<string, string>();
  for (const f of [...files].reverse()) { const m = /-(\d{6})\d{2}-\d{6}\.dump/.exec(f); if (m && !months.has(m[1])) months.set(m[1], f); }
  [...months.entries()].sort().reverse().slice(0, monthly).forEach(([, f]) => keep.add(f));
  for (const f of files) if (!keep.has(f)) for (const x of [f, f + '.json']) if (existsSync(join(dir, x))) unlinkSync(join(dir, x));
}

/** Proves a backup is usable: checksum, decrypt, restore into a scratch database, run sanity queries, drop it. */
export async function restoreCheck(opts: { adminUrl: string; file: string; passphrase?: string }) {
  const mf: Manifest = JSON.parse(readFileSync(opts.file + '.json', 'utf8'));
  if ((await sha(opts.file)) !== mf.sha256) throw new Error('Checksum mismatch: the backup file is damaged or was changed');
  let dump = opts.file; const tmpDump = opts.file + '.restore.tmp';
  if (mf.encrypted) { if (!opts.passphrase) throw new Error('This backup is encrypted: BACKUP_PASSPHRASE is required'); await decrypt(opts.file, tmpDump, opts.passphrase); dump = tmpDump; }
  const scratch = `restorecheck_${Date.now()}`; const admin = new Client({ connectionString: cnn(opts.adminUrl, 'postgres') }); await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${scratch}`);
    await run(bin('pg_restore'), ['--no-owner', '--no-privileges', '--exit-on-error', '-d', cnn(opts.adminUrl, scratch), dump], opts.adminUrl);
    const c = new Client({ connectionString: cnn(opts.adminUrl, scratch) }); await c.connect();
    try {
      const n = async (t: string) => Number((await c.query(`SELECT count(*) n FROM ${t}`)).rows[0].n);
      const counts = { businesses: await n('businesses'), users: await n('users'), customers: await n('customers'), invoices: await n('invoices'), stock_movements: await n('stock_movements'), party_ledger: await n('party_ledger') };
      const drift = Number((await c.query(`SELECT count(*) n FROM stock_balances b WHERE b.qty <> COALESCE((SELECT SUM(m.qty) FROM stock_movements m
        WHERE m.location_id=b.location_id AND m.item_id=b.item_id AND m.batch_id IS NOT DISTINCT FROM b.batch_id), 0)`)).rows[0].n);
      if (drift) throw new Error(`Restored stock balances disagree with the stock ledger in ${drift} place(s)`);
      return { ok: true, counts, createdAt: mf.createdAt };
    } finally { await c.end(); }
  } finally { await admin.query(`DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`).catch(() => undefined); await admin.end(); if (existsSync(tmpDump)) unlinkSync(tmpDump); }
}

if (require.main === module) {
  const url = process.env.BACKUP_DATABASE_URL ?? process.env.MIGRATION_DATABASE_URL; const dir = resolve(process.env.BACKUP_DIR ?? 'backups');
  if (!url) { console.error('Set BACKUP_DATABASE_URL (or MIGRATION_DATABASE_URL)'); process.exit(1); }
  const check = process.argv[2] === 'verify';
  (async () => {
    if (check) {
      const files = readdirSync(dir).filter(f => /^erp-.*\.dump(\.enc)?$/.test(f)).sort(); if (!files.length) throw new Error('No backups found in ' + dir);
      const r = await restoreCheck({ adminUrl: url, file: join(dir, process.argv[3] ?? files[files.length - 1]), passphrase: process.env.BACKUP_PASSPHRASE });
      console.log('Restore check passed:', JSON.stringify(r));
    } else {
      const m = await backup({ url, dir, passphrase: process.env.BACKUP_PASSPHRASE, keepDaily: Number(process.env.BACKUP_KEEP_DAILY ?? 14), keepMonthly: Number(process.env.BACKUP_KEEP_MONTHLY ?? 12) });
      console.log(`Backup written: ${m.file} (${m.bytes} bytes, sha256 ${m.sha256.slice(0, 12)}…${m.encrypted ? ', encrypted' : ''})`);
    }
  })().catch(e => { console.error(e.message); process.exit(1); });
}
