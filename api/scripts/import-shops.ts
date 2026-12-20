import 'dotenv/config';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { Client } from 'pg';

export interface ShopRow { no: number; area: string; areaTa: string; shop: string; shopTa: string }

/** Idempotent: areas by name, shops by source_ref ("master-list:<S.NO>"). Runs in one transaction. */
export async function importShops(url: string, rows: ShopRow[], creditLimit = '4000', businessId?: string) {
  const c = new Client({ connectionString: url }); await c.connect();
  try {
    await c.query('BEGIN');
    const bs = (await c.query('SELECT id FROM businesses')).rows;
    const biz = businessId ?? (bs.length === 1 ? bs[0].id : null);
    if (!biz) throw new Error('Several businesses exist; pass BUSINESS_ID');
    await c.query(`SELECT set_config('app.business_id',$1,true)`, [biz]);
    const areaIds = new Map<string, string>(); let newAreas = 0, newShops = 0;
    for (const r of rows) {
      if (!areaIds.has(r.area)) {
        const ex = (await c.query('SELECT id FROM areas WHERE business_id=$1 AND name=$2', [biz, r.area])).rows[0];
        if (ex) { areaIds.set(r.area, ex.id); await c.query('UPDATE areas SET name_ta=COALESCE(name_ta,$2) WHERE id=$1', [ex.id, r.areaTa]); }
        else { areaIds.set(r.area, (await c.query('INSERT INTO areas (business_id,name,name_ta) VALUES ($1,$2,$3) RETURNING id', [biz, r.area, r.areaTa])).rows[0].id); newAreas++; }
      }
      const res = await c.query(
        `INSERT INTO customers (business_id,type,name,name_ta,area_id,credit_limit,source_ref) VALUES ($1,'SHOP',$2,$3,$4,$5,$6)
         ON CONFLICT (business_id, source_ref) WHERE source_ref IS NOT NULL DO NOTHING`,
        [biz, r.shop, r.shopTa, areaIds.get(r.area), creditLimit, `master-list:${r.no}`]);
      newShops += res.rowCount ?? 0;
    }
    await c.query(`INSERT INTO audit_logs (business_id,action,table_name,new_data) VALUES ($1,'IMPORT','customers',$2)`,
      [biz, JSON.stringify({ source: 'All_210_Shops_Master_List', rows: rows.length, newShops, newAreas, creditLimit })]);
    await c.query('COMMIT');
    return { newAreas, newShops, skipped: rows.length - newShops };
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { await c.end(); }
}

if (require.main === module) {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) { console.error('MIGRATION_DATABASE_URL is required'); process.exit(1); }
  const file = process.argv[2] ?? resolve(__dirname, '../../data/shops.json');
  const rows: ShopRow[] = JSON.parse(readFileSync(file, 'utf8'));
  importShops(url, rows, process.env.CREDIT_LIMIT ?? '4000', process.env.BUSINESS_ID)
    .then(r => console.log(`Imported: ${r.newShops} new shops, ${r.newAreas} new areas, ${r.skipped} already present.`))
    .catch(e => { console.error(e.message); process.exit(1); });
}
