import 'dotenv/config';
import { randomBytes } from 'crypto';
import { Client } from 'pg';
import { hashPassword } from '../src/auth/password';

/** Idempotent starter data for one business. Passwords are generated and printed once; nothing weak is hardcoded. */
export async function seed(url: string, opts: { businessName?: string; adminPhone: string; minimal?: boolean; passwords?: Record<string, string> }) {
  const c = new Client({ connectionString: url }); await c.connect();
  const out: Record<string, string> = {};
  try {
    await c.query('BEGIN');
    let b = (await c.query('SELECT id FROM businesses LIMIT 1')).rows[0];
    if (b) { await c.query('ROLLBACK'); return { skipped: true } as any; }
    b = (await c.query('INSERT INTO businesses (name) VALUES ($1) RETURNING id', [opts.businessName ?? 'My Food Business'])).rows[0];
    await c.query(`SELECT set_config('app.business_id',$1,false)`, [b.id]);
    const mk = async (name: string, phone: string, role: string, key: string) => {
      const pw = opts.passwords?.[key] ?? randomBytes(9).toString('base64url'); out[key] = pw;
      return (await c.query('INSERT INTO users (business_id,name,phone,password_hash,role) VALUES ($1,$2,$3,$4,$5) RETURNING id', [b.id, name, phone, await hashPassword(pw), role])).rows[0].id;
    };
    await mk('Admin', opts.adminPhone, 'ADMIN', 'admin');
    const demo = !opts.minimal;   // minimal = a real deployment: admin, locations and the product list only, no demo people, shops or vendors
    const mgr = demo ? await mk('Manager', '9000000002', 'MANAGER', 'manager') : null;
    if (demo) { await mk('Driver 1', '9000000003', 'DRIVER', 'driver1'); await mk('Driver 2', '9000000004', 'DRIVER', 'driver2'); }
    if (demo) await c.query(`INSERT INTO user_permissions (user_id, permission_code) VALUES ($1,'stock.transfer'),($1,'purchase.manage'),($1,'customers.manage'),($1,'trips.manage'),($1,'sales.bill'),($1,'payments.collect')`, [mgr]);
    const loc = async (n: string, t: string) => (await c.query('INSERT INTO locations (business_id,name,type) VALUES ($1,$2,$3) RETURNING id', [b.id, n, t])).rows[0].id;
    for (const [n, t] of [['Main Warehouse', 'WAREHOUSE'], ['Factory', 'FACTORY'], ['In Transit', 'IN_TRANSIT'], ['Damaged', 'DAMAGED'], ['Expired', 'EXPIRED'], ['Returns Inspection', 'INSPECTION'], ['Wastage', 'WASTAGE']]) await loc(n, t);
    const areaIds: string[] = [];
    if (demo) {
    for (const a of ['Area 1', 'Area 2', 'Area 3']) areaIds.push((await c.query('INSERT INTO areas (business_id,name) VALUES ($1,$2) RETURNING id', [b.id, a])).rows[0].id);
    const veh = (await c.query('INSERT INTO vehicles (business_id,reg_no,vehicle_type,description) VALUES ($1,$2,$3,$4) RETURNING id', [b.id, 'TN01AB1234', 'Jeeto', 'Delivery van 1'])).rows[0];
    await c.query("INSERT INTO locations (business_id,name,type,vehicle_id) VALUES ($1,'Vehicle TN01AB1234','VEHICLE',$2)", [b.id, veh.id]);
    for (let n = 1; n <= 10; n++) await c.query("INSERT INTO customers (business_id,type,name,owner_name,phone,area_id) VALUES ($1,'SHOP',$2,$3,$4,$5)", [b.id, 'Sample Shop ' + n, 'Owner ' + n, '98000000' + String(n).padStart(2, '0'), areaIds[(n - 1) % 3]]);
    for (let n = 1; n <= 5; n++) await c.query("INSERT INTO customers (business_id,type,name,phone,area_id) VALUES ($1,'INDIVIDUAL',$2,$3,$4)", [b.id, 'Sample Customer ' + n, '97000000' + String(n).padStart(2, '0'), areaIds[(n - 1) % 3]]);
    }
    const items: [string, string, string, number, boolean, number | null, boolean, [string, number, number][]][] = [
      // name, kind, unit, gst, loose, shelfLife, batch, packs[name, conversion, price]
      ['Idli/Dosa Batter', 'FINISHED', 'kg', 0, false, 4, true, [['500 g pack', 0.5, 30], ['1 kg pack', 1, 55]]],
      ['Rice Flour', 'FINISHED', 'kg', 0, true, 180, false, [['500 g pack', 0.5, 28], ['1 kg pack', 1, 50], ['Loose (per kg)', 1, 48]]],
      ['Ragi Flour', 'FINISHED', 'kg', 0, true, 180, false, [['500 g pack', 0.5, 40], ['1 kg pack', 1, 75], ['Loose (per kg)', 1, 72]]],
      ['Kambu Flour', 'FINISHED', 'kg', 0, true, 180, false, [['1 kg pack', 1, 65], ['Loose (per kg)', 1, 62]]],
      ['Adhirasam Flour', 'FINISHED', 'kg', 0, false, 120, false, [['500 g pack', 0.5, 45]]],
      ['Deepam Oil', 'FINISHED', 'l', 5, false, 365, false, [['500 ml bottle', 0.5, 90], ['1 l bottle', 1, 170]]],
      ['Chappati', 'FINISHED', 'pcs', 0, false, 3, true, [['Pack of 10', 10, 60]]],
      ['Raw Rice', 'RAW', 'kg', 0, false, null, false, []], ['Urad Dal', 'RAW', 'kg', 0, false, null, false, []],
      ['Packing Cover 500 g', 'PACKAGING', 'pcs', 12, false, null, false, []],
    ];
    for (const [n, k, u, g, loose, shelf, batch, packs] of items) {
      const it = (await c.query('INSERT INTO items (business_id,name,kind,base_unit,gst_rate,allow_loose,shelf_life_days,track_batch) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [b.id, n, k, u, g, loose, shelf, batch])).rows[0];
      for (const [pn, conv, price] of packs) {
        const p = (await c.query('INSERT INTO item_packs (business_id,item_id,name,conversion_qty,is_loose) VALUES ($1,$2,$3,$4,$5) RETURNING id', [b.id, it.id, pn, conv, pn.startsWith('Loose')])).rows[0];
        await c.query('INSERT INTO price_list_items (business_id,pack_id,price,min_price) VALUES ($1,$2,$3,$4)', [b.id, p.id, price, Math.floor(price * 0.9)]);
      }
    }
    if (demo) await c.query('INSERT INTO vendors (business_id,name) VALUES ($1,$2)', [b.id, 'Sample Rice Mill']);
    await c.query('COMMIT');
    return { businessId: b.id, credentials: out } as any;
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { await c.end(); }
}

if (require.main === module) {
  const url = process.env.MIGRATION_DATABASE_URL;
  const phone = process.env.ADMIN_PHONE;
  if (!url || !phone) { console.error('MIGRATION_DATABASE_URL and ADMIN_PHONE are required'); process.exit(1); }
  (() => { const pw = process.env.ADMIN_PASSWORD; if (pw && pw.length < 10) { console.error('ADMIN_PASSWORD must be at least 10 characters'); process.exit(1); }
    return seed(url, { adminPhone: phone, businessName: process.env.BUSINESS_NAME, minimal: process.env.SEED_MINIMAL === 'true', passwords: pw ? { admin: pw } : undefined }); })().then(r => {
    if (r.skipped) return console.log('Already seeded; nothing changed.');
    console.log('Business', r.businessId, '\nSave these now — they are not stored anywhere in plain text:');
    console.log(`  admin   ${phone}      ${r.credentials.admin}\n  manager 9000000002  ${r.credentials.manager}\n  driver1 9000000003  ${r.credentials.driver1}
  driver2 9000000004  ${r.credentials.driver2}`);
  }).catch(e => { console.error(e.message); process.exit(1); });
}
