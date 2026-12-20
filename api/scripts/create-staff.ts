import 'dotenv/config';
import { randomInt } from 'crypto';
import { readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { Client } from 'pg';
import { hashPassword } from '../src/auth/password';

export interface Staff { name: string; phone: string | null; role: 'ADMIN' | 'MANAGER' | 'DRIVER'; title?: string; permissions: string[] }
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const tempPassword = () => Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('') + '#7';

/** Idempotent by phone: existing users are left untouched (no password change). Entries without a phone are reported and skipped. */
export async function createStaff(url: string, staff: Staff[], businessId?: string) {
  const c = new Client({ connectionString: url }); await c.connect();
  const created: { name: string; phone: string; role: string; title?: string; password: string }[] = [];
  const existing: string[] = [], skipped: string[] = [];
  try {
    await c.query('BEGIN');
    const bs = (await c.query('SELECT id FROM businesses')).rows;
    const biz = businessId ?? (bs.length === 1 ? bs[0].id : null);
    if (!biz) throw new Error('Several businesses exist; pass BUSINESS_ID');
    await c.query(`SELECT set_config('app.business_id',$1,true)`, [biz]);
    const known = new Set((await c.query('SELECT code FROM permissions')).rows.map((r: any) => r.code));
    for (const s of staff) {
      if (!s.phone) { skipped.push(`${s.name} (no phone number)`); continue; }
      if (!/^[0-9+]{8,15}$/.test(s.phone)) throw new Error(`Bad phone for ${s.name}`);
      const bad = s.permissions.filter(p => !known.has(p)); if (bad.length) throw new Error(`Unknown permission for ${s.name}: ${bad.join(', ')}`);
      if ((await c.query('SELECT 1 FROM users WHERE business_id=$1 AND phone=$2', [biz, s.phone])).rowCount) { existing.push(s.name); continue; }
      const pw = tempPassword();
      const id = (await c.query('INSERT INTO users (business_id,name,phone,password_hash,role) VALUES ($1,$2,$3,$4,$5) RETURNING id', [biz, s.name, s.phone, await hashPassword(pw), s.role])).rows[0].id;
      if (s.permissions.length) await c.query('INSERT INTO user_permissions (user_id, permission_code) SELECT $1, unnest($2::text[])', [id, s.permissions]);
      await c.query(`INSERT INTO audit_logs (business_id,action,table_name,record_id,new_data) VALUES ($1,'CREATE','users',$2,$3)`, [biz, id, JSON.stringify({ name: s.name, phone: s.phone, role: s.role, permissions: s.permissions, via: 'create-staff' })]);
      created.push({ name: s.name, phone: s.phone, role: s.role, title: s.title, password: pw });
    }
    await c.query('COMMIT');
    return { created, existing, skipped };
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { await c.end(); }
}

if (require.main === module) {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) { console.error('MIGRATION_DATABASE_URL is required'); process.exit(1); }
  const staff: Staff[] = JSON.parse(readFileSync(process.argv[2] ?? resolve(__dirname, '../../data/staff.json'), 'utf8'));
  createStaff(url, staff, process.env.BUSINESS_ID).then(r => {
    if (r.created.length) {      // one-time passwords go to a private file, never to the console or logs
      const out = process.env.STAFF_PASSWORDS_FILE ?? resolve(__dirname, '../.staff-passwords.txt');
      writeFileSync(out, r.created.map(x => `${x.name}\t${x.title ?? x.role}\t${x.phone}\t${x.password}`).join('\n') + '\n', { mode: 0o600, flag: 'a' });
      console.log(`Created ${r.created.length}: ${r.created.map(x => x.name).join(', ')}\nOne-time passwords saved to ${out}`);
    }
    if (r.existing.length) console.log(`Already existed (unchanged): ${r.existing.join(', ')}`);
    if (r.skipped.length) console.log(`Skipped: ${r.skipped.join('; ')}`);
  }).catch(e => { console.error(e.message); process.exit(1); });
}
