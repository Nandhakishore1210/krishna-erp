import 'dotenv/config';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { Client } from 'pg';

/** Business details for the bills, and the staff register with salaries. Safe to run again: it never overwrites a salary that was already set, and never touches a name that exists. */
export async function loadInitialData(url: string, biz: any, emps: any[], businessId?: string, catalog?: any[], vehicles?: { regNo: string; type: string }[]) {
  const c = new Client({ connectionString: url }); await c.connect(); const out = { updatedBusiness: false, addedEmployees: 0, salariesSet: 0, addedItems: 0, addedVehicles: 0 };
  try {
    await c.query('BEGIN');
    const bs = (await c.query('SELECT id FROM businesses')).rows; const id = businessId ?? (bs.length === 1 ? bs[0].id : null); if (!id) throw new Error('Several businesses exist; pass BUSINESS_ID');
    await c.query(`SELECT set_config('app.business_id',$1,true)`, [id]);
    if (biz) { await c.query('UPDATE businesses SET name=$2, tagline=$3, address=$4, phone=$5, email=$6, gstin=$7, product_line=$8 WHERE id=$1', [id, biz.name, biz.tagline, biz.address, biz.phone, biz.email, biz.gstin, biz.productLine]); out.updatedBusiness = true; }
    for (const e of emps) {
      const ex = (await c.query(`SELECT id, monthly_salary, daily_rate FROM employees WHERE business_id=$1 AND (($2::text IS NOT NULL AND phone=$2) OR lower(name)=lower($3)) ORDER BY (phone=$2) DESC NULLS LAST LIMIT 1`, [id, e.phone, e.name])).rows[0];
      if (!ex) { await c.query(`INSERT INTO employees (business_id,name,phone,designation,pay_type,monthly_salary,daily_rate,joined_on) VALUES ($1,$2,$3,$4,$5,$6,$7,CURRENT_DATE)`, [id, e.name, e.phone, e.designation, e.payType, e.monthlySalary ?? null, e.dailyRate ?? null]); out.addedEmployees++; if (e.monthlySalary || e.dailyRate) out.salariesSet++; continue; }
      if (ex.monthly_salary === null && ex.daily_rate === null && (e.monthlySalary || e.dailyRate)) {
        await c.query('UPDATE employees SET pay_type=$2, monthly_salary=$3, daily_rate=$4 WHERE id=$1', [ex.id, e.payType, e.monthlySalary ?? null, e.dailyRate ?? null]); out.salariesSet++;
      } else if (ex.monthly_salary === null && ex.daily_rate === null) await c.query('UPDATE employees SET pay_type=$2 WHERE id=$1', [ex.id, e.payType]);
    }
    for (const it of catalog ?? []) {   // starter catalogue: only adds names that do not exist yet
      const r = await c.query(`INSERT INTO items (business_id,name,kind,base_unit,gst_rate,allow_loose,shelf_life_days) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (business_id,name) DO NOTHING RETURNING id`, [id, it.name, it.kind, it.unit, it.gst ?? 0, !!it.loose, it.shelfDays ?? null]);
      if (!r.rowCount) continue; out.addedItems++;
      for (const [pn, conv, price] of it.packs ?? []) {
        const p = (await c.query('INSERT INTO item_packs (business_id,item_id,name,conversion_qty,is_loose) VALUES ($1,$2,$3,$4,$5) RETURNING id', [id, r.rows[0].id, pn, conv, pn.startsWith('Loose')])).rows[0];
        await c.query('INSERT INTO price_list_items (business_id,pack_id,price,min_price) VALUES ($1,$2,$3,$4)', [id, p.id, price, Math.floor(price * 0.9)]);
      }
    }
    for (const v of vehicles ?? []) {   // fleet: a vehicle is also a stock location, so both are created together; existing numbers are left alone
      const r = await c.query(`INSERT INTO vehicles (business_id,reg_no,vehicle_type) VALUES ($1,$2,$3) ON CONFLICT (business_id,reg_no) DO NOTHING RETURNING id`, [id, v.regNo.toUpperCase(), v.type]);
      if (!r.rowCount) continue; out.addedVehicles++;
      await c.query(`INSERT INTO locations (business_id,name,type,vehicle_id) VALUES ($1,$2,'VEHICLE',$3)`, [id, `${v.type} ${v.regNo.toUpperCase()}`, r.rows[0].id]);
    }
    await c.query('COMMIT'); return out;
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { await c.end(); }
}

if (require.main === module) {
  const url = process.env.MIGRATION_DATABASE_URL; if (!url) { console.error('MIGRATION_DATABASE_URL is required'); process.exit(1); }
  const d = resolve(__dirname, '../../data'); const rd = (f: string) => JSON.parse(readFileSync(resolve(d, f), 'utf8'));
  loadInitialData(url, rd('business.json'), rd('employees.json'), process.env.BUSINESS_ID, rd('catalog.json').items, rd('vehicles.json'))
    .then(r => console.log(`Business details ${r.updatedBusiness ? 'saved' : 'unchanged'}; ${r.addedEmployees} staff added; ${r.salariesSet} salaries set; ${r.addedItems} products added; ${r.addedVehicles} vehicles added.`)).catch(e => { console.error(e.message); process.exit(1); });
}
