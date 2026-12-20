import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Ctx } from '../db/db.service';

export interface Move {
  itemId: string; locationId: string; batchId?: string | null; qty: string; unitCost?: string | null;
  reason: string; refType: string; refId: string; refLineId: string; tripId?: string | null;
}

@Injectable()
export class StockService {
  /** The ONLY way stock changes: append to the ledger. A DB trigger updates stock_balances in the same transaction;
   *  the CHECK (qty >= 0) constraint rejects any movement that would go negative. */
  async post(c: PoolClient, ctx: Ctx, m: Move) {
    await c.query(
      `INSERT INTO stock_movements (business_id,item_id,batch_id,location_id,qty,unit_cost,reason,ref_type,ref_id,ref_line_id,trip_id,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [ctx.businessId, m.itemId, m.batchId ?? null, m.locationId, m.qty, m.unitCost ?? null, m.reason, m.refType, m.refId, m.refLineId, m.tripId ?? null, ctx.userId]);
  }

  async getItem(c: PoolClient, itemId: string, lock = false) {
    const it = (await c.query(`SELECT * FROM items WHERE id=$1 AND is_active ${lock ? 'FOR UPDATE' : ''}`, [itemId])).rows[0];
    if (!it) throw new NotFoundException('Item not found or inactive');
    return it;
  }
  async getLocation(c: PoolClient, id: string, types?: string[]) {
    const l = (await c.query('SELECT * FROM locations WHERE id=$1 AND is_active', [id])).rows[0];
    if (!l) throw new NotFoundException('Location not found or inactive');
    if (types && !types.includes(l.type)) throw new BadRequestException(`Location "${l.name}" must be one of: ${types.join(', ')}`);
    return l;
  }
  async locationByType(c: PoolClient, type: string) {
    const l = (await c.query('SELECT * FROM locations WHERE type=$1 AND is_active ORDER BY name LIMIT 1', [type])).rows[0];
    if (!l) throw new BadRequestException(`No active ${type} location is configured`);
    return l;
  }

  /** Find or create the batch for a tracked item. Expiry defaults to mfg date + shelf life. */
  async resolveBatch(c: PoolClient, ctx: Ctx, item: any, o: { batchId?: string; batchNo?: string; expiryDate?: string; mfgDate?: string; unitCost?: string }, creating: boolean) {
    if (!item.track_batch) { if (o.batchId || o.batchNo) throw new BadRequestException(`${item.name} is not batch-tracked`); return null; }
    if (o.batchId) {
      const b = (await c.query('SELECT id FROM batches WHERE id=$1 AND item_id=$2', [o.batchId, item.id])).rows[0];
      if (!b) throw new NotFoundException('Batch not found for this item');
      return b.id as string;
    }
    if (!creating) throw new BadRequestException(`${item.name} is batch-tracked: batchId is required`);
    if (!o.batchNo) throw new BadRequestException(`${item.name} is batch-tracked: batchNo is required`);
    const r = await c.query(
      `INSERT INTO batches (business_id,item_id,batch_no,mfg_date,expiry_date,unit_cost)
       VALUES ($1,$2,$3,$4::date,COALESCE($5::date, CASE WHEN $6::int IS NOT NULL THEN COALESCE($4::date,current_date)+$6::int END),$7)
       ON CONFLICT (item_id,batch_no) DO UPDATE SET batch_no=EXCLUDED.batch_no RETURNING id`,
      [ctx.businessId, item.id, o.batchNo, o.mfgDate ?? null, o.expiryDate ?? null, item.shelf_life_days, o.unitCost ?? null]);
    return r.rows[0].id as string;
  }

  /** Weighted-average cost. Call BEFORE posting the incoming movement; item row must be locked. */
  async applyAvgCost(c: PoolClient, itemId: string, inQty: string, rate: string) {
    await c.query(
      `UPDATE items SET avg_cost = CASE
          WHEN oh.q + $2::numeric <= 0 THEN $3::numeric
          ELSE round((oh.q*avg_cost + $2::numeric*$3::numeric)/(oh.q+$2::numeric), 4) END, updated_at=now()
       FROM (SELECT COALESCE(SUM(qty),0) AS q FROM stock_balances WHERE item_id=$1) oh WHERE items.id=$1`,
      [itemId, inQty, rate]);
  }
}

import { toMilli, fromMilli } from '../common/decimal';
export interface Alloc { batchId: string | null; qty: string }

/** First-expiry-first-out allocation of `qty` across the batches of an item at a location (expired batches are skipped).
 *  Rows are locked so two concurrent sales cannot pick the same stock. Returns null if stock is insufficient. */
export async function allocateFifo(c: PoolClient, itemId: string, locationId: string, qty: string, asOf: string): Promise<Alloc[] | null> {
  const { rows } = await c.query(
    `SELECT b.batch_id, b.qty FROM stock_balances b LEFT JOIN batches bt ON bt.id = b.batch_id
     WHERE b.item_id = $1 AND b.location_id = $2 AND b.qty > 0 AND (bt.expiry_date IS NULL OR bt.expiry_date >= $3::date)
     ORDER BY bt.expiry_date NULLS LAST, b.id FOR UPDATE OF b`, [itemId, locationId, asOf]);
  let need = toMilli(qty); const out: Alloc[] = [];
  for (const r of rows) {
    if (need <= 0n) break;
    const have = toMilli(r.qty); const take = have < need ? have : need;
    out.push({ batchId: r.batch_id, qty: fromMilli(take) }); need -= take;
  }
  return need > 0n ? null : out;
}
