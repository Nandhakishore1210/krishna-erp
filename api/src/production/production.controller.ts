import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PoolClient } from 'pg';
import { Db, Ctx } from '../db/db.service';
import { Perm, Roles } from '../auth/guards';
import { ZodPipe, z, uuid, text, posQty, nonNegMoney, isoDate } from '../common/zod';
import { audit } from '../common/audit';
import { StockService, allocateFifo } from '../stock/stock.service';

const recipeSchema = z.object({
  outputItemId: uuid, name: text(120), outputQty: posQty, notes: z.string().max(300).optional(),
  lines: z.array(z.object({ itemId: uuid, qty: posQty })).min(1).max(40),
  packaging: z.array(z.object({ packId: uuid, itemId: uuid, qtyPerPack: posQty })).max(40).default([]),
}).strict();
const produceSchema = z.object({
  clientTxnId: uuid, recipeId: uuid, locationId: uuid, productionDate: isoDate, scale: posQty,
  output: z.array(z.object({ packId: uuid, packs: posQty })).min(1).max(20),
  actual: z.array(z.object({ itemId: uuid, qty: posQty })).max(60).default([]),     // overrides for raw/packaging actually used
  overheadCost: nonNegMoney.default('0'), notes: z.string().max(300).optional(),
}).strict();

@Roles('ADMIN', 'MANAGER')
@Perm('production.manage')
@Controller()
export class ProductionController {
  constructor(private db: Db, private stock: StockService) {}

  // ---- recipes (a change = a new version; posted batches keep pointing at the version they used) ----
  @Post('recipes')
  createRecipe(@Req() req: any, @Body(new ZodPipe(recipeSchema)) b: z.infer<typeof recipeSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const out = await this.stock.getItem(c, b.outputItemId);
      if (out.kind !== 'FINISHED') throw new BadRequestException('A recipe makes a finished product');
      const ids = [...b.lines.map(l => l.itemId)]; if (new Set(ids).size !== ids.length) throw new BadRequestException('An ingredient appears twice');
      const items = (await c.query('SELECT id, kind FROM items WHERE id = ANY($1::uuid[]) AND is_active', [[...ids, ...b.packaging.map(p => p.itemId)]])).rows;
      for (const l of b.lines) { const it = items.find((x: any) => x.id === l.itemId); if (!it) throw new BadRequestException('Unknown ingredient'); if (it.kind === 'FINISHED') throw new BadRequestException('A finished product cannot be an ingredient'); }
      for (const p of b.packaging) {
        const it = items.find((x: any) => x.id === p.itemId); if (!it || it.kind !== 'PACKAGING') throw new BadRequestException('Packaging lines must use PACKAGING items');
        if (!(await c.query('SELECT 1 FROM item_packs WHERE id=$1 AND item_id=$2 AND is_active', [p.packId, b.outputItemId])).rowCount) throw new BadRequestException('Pack does not belong to the output item');
      }
      const version = (await c.query('SELECT COALESCE(max(version),0)+1 v FROM recipes WHERE output_item_id=$1', [b.outputItemId])).rows[0].v;
      await c.query('UPDATE recipes SET is_active=false WHERE output_item_id=$1 AND is_active', [b.outputItemId]);
      const id = randomUUID();
      await c.query('INSERT INTO recipes (id,business_id,output_item_id,name,output_qty,version,notes,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, ctx.businessId, b.outputItemId, b.name, b.outputQty, version, b.notes ?? null, ctx.userId]);
      for (const l of b.lines) await c.query('INSERT INTO recipe_lines (recipe_id,item_id,qty) VALUES ($1,$2,$3)', [id, l.itemId, l.qty]);
      for (const p of b.packaging) await c.query('INSERT INTO recipe_packaging (recipe_id,pack_id,item_id,qty_per_pack) VALUES ($1,$2,$3,$4)', [id, p.packId, p.itemId, p.qtyPerPack]);
      await audit(c, ctx, 'CREATE', 'recipes', id, null, { ...b, version });
      return { id, version };
    });
  }

  @Get('recipes') recipes(@Req() req: any, @Query('all') all?: string) {
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT r.id, r.name, r.version, r.is_active, r.output_qty::text, r.notes, i.name AS output_item, i.base_unit, r.output_item_id,
        (SELECT json_agg(json_build_object('itemId',l.item_id,'item',it.name,'qty',l.qty::text,'unit',it.base_unit) ORDER BY it.name) FROM recipe_lines l JOIN items it ON it.id=l.item_id WHERE l.recipe_id=r.id) AS lines,
        (SELECT COALESCE(json_agg(json_build_object('packId',p.pack_id,'pack',ip.name,'itemId',p.item_id,'item',it.name,'qtyPerPack',p.qty_per_pack::text) ORDER BY ip.name),'[]') FROM recipe_packaging p JOIN item_packs ip ON ip.id=p.pack_id JOIN items it ON it.id=p.item_id WHERE p.recipe_id=r.id) AS packaging
       FROM recipes r JOIN items i ON i.id=r.output_item_id WHERE ($1::boolean OR r.is_active) ORDER BY i.name, r.version DESC`, [all === 'true'])).rows);
  }

  // ---- production ----
  @Post('production')
  produce(@Req() req: any, @Body(new ZodPipe(produceSchema)) b: z.infer<typeof produceSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, c => this.post(c, ctx, b));
  }

  private async post(c: PoolClient, ctx: Ctx, b: z.infer<typeof produceSchema>) {
    const dup = (await c.query('SELECT id, batch_no, unit_cost::text, total_cost::text FROM production_batches WHERE client_txn_id=$1', [b.clientTxnId])).rows[0];
    if (dup) return { id: dup.id, batchNo: dup.batch_no, unitCost: dup.unit_cost, totalCost: dup.total_cost, duplicate: true };

    const rc = (await c.query('SELECT * FROM recipes WHERE id=$1 AND is_active', [b.recipeId])).rows[0];
    if (!rc) throw new NotFoundException('Recipe not found, or a newer version replaced it');
    const loc = await this.stock.getLocation(c, b.locationId, ['FACTORY', 'WAREHOUSE']);
    const lines = (await c.query('SELECT item_id, qty::text FROM recipe_lines WHERE recipe_id=$1', [rc.id])).rows;
    const pk = (await c.query('SELECT pack_id, item_id, qty_per_pack::text FROM recipe_packaging WHERE recipe_id=$1', [rc.id])).rows;

    // output packs -> base quantity (SQL numeric: exact)
    const packIds = b.output.map(o => o.packId); if (new Set(packIds).size !== packIds.length) throw new BadRequestException('A pack appears twice in the output');
    const packs = (await c.query('SELECT id, item_id, conversion_qty::text FROM item_packs WHERE id = ANY($1::uuid[]) AND is_active', [packIds])).rows;
    if (packs.length !== packIds.length || packs.some((p: any) => p.item_id !== rc.output_item_id)) throw new BadRequestException('Output packs must belong to the recipe\'s finished product');
    const outRows = (await c.query(`SELECT p, round(pk*cq,3)::text AS base FROM unnest($1::uuid[], $2::numeric[]) AS t(p, pk) JOIN (SELECT unnest($1::uuid[]) pid, unnest($3::numeric[]) cq) q ON q.pid = t.p`,
      [packIds, b.output.map(o => o.packs), packIds.map(id => packs.find((p: any) => p.id === id).conversion_qty)])).rows;
    const baseOf = (packId: string) => outRows.find((r: any) => r.p === packId).base as string;
    const actualOutput = (await c.query('SELECT COALESCE(SUM(x),0)::text s FROM unnest($1::numeric[]) x', [outRows.map((r: any) => r.base)])).rows[0].s as string;
    const planned = (await c.query('SELECT round($1::numeric*$2::numeric,3)::text p', [rc.output_qty, b.scale])).rows[0].p as string;
    const wastage = (await c.query('SELECT GREATEST($1::numeric-$2::numeric,0)::text w', [planned, actualOutput])).rows[0].w as string;

    // required consumption: standard from the recipe (x scale) and the packaging formula (per pack made)
    type Need = { itemId: string; kind: 'MATERIAL' | 'PACKAGING'; standard: string };
    const needs = new Map<string, Need>();
    for (const l of lines) needs.set(l.item_id, { itemId: l.item_id, kind: 'MATERIAL', standard: (await c.query('SELECT round($1::numeric*$2::numeric,3)::text q', [l.qty, b.scale])).rows[0].q });
    for (const p of pk) {
      const made = b.output.find(o => o.packId === p.pack_id); if (!made) continue;
      const q = (await c.query('SELECT round($1::numeric*$2::numeric,3)::text q', [p.qty_per_pack, made.packs])).rows[0].q as string;
      const cur = needs.get(p.item_id);
      needs.set(p.item_id, { itemId: p.item_id, kind: 'PACKAGING', standard: cur ? (await c.query('SELECT ($1::numeric+$2::numeric)::text q', [cur.standard, q])).rows[0].q : q });
    }
    for (const a of b.actual) if (!needs.has(a.itemId)) throw new BadRequestException('Actual quantity given for an item that is not in the recipe');

    // lock items in a stable order (no deadlocks between concurrent batches)
    const lockIds = [...new Set([rc.output_item_id, ...needs.keys()])].sort();
    for (const id of lockIds) await this.stock.getItem(c, id, true);

    const id = randomUUID();
    const batchNo = (await c.query(`SELECT next_doc_no($1,'PROD','PROD',$2::date)`, [ctx.businessId, b.productionDate])).rows[0].next_doc_no as string;
    await c.query(`INSERT INTO production_batches (id,business_id,batch_no,client_txn_id,production_date,recipe_id,location_id,output_item_id,scale,planned_output,actual_output,wastage_qty,overhead_cost,notes,created_by)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [id, ctx.businessId, batchNo, b.clientTxnId, b.productionDate, rc.id, loc.id, rc.output_item_id, b.scale, planned, actualOutput, wastage, b.overheadCost, b.notes ?? null, ctx.userId]);

    for (const n of [...needs.values()].sort((x, y) => x.itemId.localeCompare(y.itemId))) {
      const item = await this.stock.getItem(c, n.itemId);
      const actual = b.actual.find(a => a.itemId === n.itemId)?.qty ?? n.standard;
      const allocs = item.track_batch ? await allocateFifo(c, n.itemId, loc.id, actual, b.productionDate) : [{ batchId: null, qty: actual }];
      if (!allocs) throw new ConflictException(`Insufficient ${item.name} at ${loc.name}`);
      for (const a of allocs) {
        const lineId = randomUUID();
        const stdPart = allocs.length === 1 ? n.standard : (await c.query('SELECT round($1::numeric*$2::numeric/$3::numeric,3)::text q', [n.standard, a.qty, actual])).rows[0].q;
        await c.query('INSERT INTO production_consumption (id,business_id,production_id,item_id,batch_id,kind,standard_qty,actual_qty,unit_cost) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
          [lineId, ctx.businessId, id, n.itemId, a.batchId, n.kind, stdPart, a.qty, item.avg_cost]);
        await this.stock.post(c, ctx, { itemId: n.itemId, batchId: a.batchId, locationId: loc.id, qty: `-${a.qty}`, unitCost: item.avg_cost, reason: 'PRODUCTION_OUT', refType: 'PRODUCTION', refId: id, refLineId: lineId });
      }
    }

    // cost: materials + packaging + overhead, spread over what was actually produced
    const cost = (await c.query(
      `SELECT COALESCE(SUM(actual_qty*unit_cost) FILTER (WHERE kind='MATERIAL'),0)::numeric(14,2) AS mat, COALESCE(SUM(actual_qty*unit_cost) FILTER (WHERE kind='PACKAGING'),0)::numeric(14,2) AS pack
       FROM production_consumption WHERE production_id=$1`, [id])).rows[0];
    const t = (await c.query('SELECT ($1::numeric+$2::numeric+$3::numeric)::numeric(14,2)::text total, round(($1::numeric+$2::numeric+$3::numeric)/$4::numeric,4)::text unit', [cost.mat, cost.pack, b.overheadCost, actualOutput])).rows[0];

    const outItem = await this.stock.getItem(c, rc.output_item_id);
    const fb = await this.stock.resolveBatch(c, ctx, outItem, { batchNo, mfgDate: b.productionDate, unitCost: t.unit }, true);
    await this.stock.applyAvgCost(c, outItem.id, actualOutput, t.unit);
    await this.stock.post(c, ctx, { itemId: outItem.id, batchId: fb, locationId: loc.id, qty: actualOutput, unitCost: t.unit, reason: 'PRODUCTION_IN', refType: 'PRODUCTION', refId: id, refLineId: id });
    for (const o of b.output) await c.query('INSERT INTO production_output (business_id,production_id,pack_id,packs_count,base_qty,finished_batch_id) VALUES ($1,$2,$3,$4,$5,$6)', [ctx.businessId, id, o.packId, o.packs, baseOf(o.packId), fb]);
    await c.query('UPDATE production_batches SET material_cost=$2, packaging_cost=$3, total_cost=$4, unit_cost=$5, finished_batch_id=$6 WHERE id=$1', [id, cost.mat, cost.pack, t.total, t.unit, fb]);
    await audit(c, ctx, 'POST', 'production_batches', id, null, { batchNo, recipe: rc.id, planned, actualOutput, wastage, totalCost: t.total, unitCost: t.unit });
    return { id, batchNo, plannedOutput: planned, actualOutput, wastage, materialCost: cost.mat, packagingCost: cost.pack, totalCost: t.total, unitCost: t.unit };
  }

  @Get('production') list(@Req() req: any, @Query('from') from?: string, @Query('to') to?: string) {
    for (const d of [from, to]) if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new BadRequestException('Dates must be YYYY-MM-DD');
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT p.id, p.batch_no, p.production_date::text, p.status, i.name AS item, i.base_unit, p.planned_output::text, p.actual_output::text, p.wastage_qty::text, p.total_cost::text, p.unit_cost::text, l.name AS location,
         (SELECT bt.expiry_date::text FROM batches bt WHERE bt.id=p.finished_batch_id) AS expiry_date
       FROM production_batches p JOIN items i ON i.id=p.output_item_id JOIN locations l ON l.id=p.location_id
       WHERE ($1::date IS NULL OR p.production_date >= $1) AND ($2::date IS NULL OR p.production_date <= $2) ORDER BY p.production_date DESC, p.created_at DESC LIMIT 200`, [from ?? null, to ?? null])).rows);
  }

  @Get('production/:id') one(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(req.ctx, async c => {
      const p = (await c.query(`SELECT p.*, p.production_date::text AS production_date_s, i.name AS item FROM production_batches p JOIN items i ON i.id=p.output_item_id WHERE p.id=$1`, [id])).rows[0];
      if (!p) throw new NotFoundException();
      p.consumption = (await c.query(
        `SELECT it.name AS item, it.base_unit, pc.kind, SUM(pc.standard_qty)::text AS standard, SUM(pc.actual_qty)::text AS actual,
           (SUM(pc.actual_qty)-SUM(pc.standard_qty))::text AS variance,
           CASE WHEN SUM(pc.standard_qty)=0 THEN NULL ELSE round((SUM(pc.actual_qty)-SUM(pc.standard_qty))*100/SUM(pc.standard_qty),2)::text END AS variance_pct
         FROM production_consumption pc JOIN items it ON it.id=pc.item_id WHERE pc.production_id=$1 GROUP BY it.name, it.base_unit, pc.kind ORDER BY pc.kind, it.name`, [id])).rows;
      p.output = (await c.query(`SELECT ip.name AS pack, o.packs_count::text, o.base_qty::text FROM production_output o JOIN item_packs ip ON ip.id=o.pack_id WHERE o.production_id=$1`, [id])).rows;
      return p;
    });
  }

  /** Undo a batch while its finished stock is still where it was made (otherwise the stock check refuses). */
  @Post('production/:id/cancel')
  cancel(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(z.object({ reason: text(200) }).strict())) b: { reason: string }) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const p = (await c.query(`SELECT * FROM production_batches WHERE id=$1 AND status='POSTED' FOR UPDATE`, [id])).rows[0];
      if (!p) throw new BadRequestException('Batch not found or already cancelled');
      const ms = (await c.query(`SELECT * FROM stock_movements WHERE ref_type='PRODUCTION' AND ref_id=$1 ORDER BY qty DESC`, [id])).rows;   // finished stock out first (fails fast if it has moved)
      try {
        for (const m of ms) await this.stock.post(c, ctx, { itemId: m.item_id, batchId: m.batch_id, locationId: m.location_id, qty: m.qty.startsWith('-') ? m.qty.slice(1) : `-${m.qty}`,
          unitCost: m.unit_cost, reason: m.reason === 'PRODUCTION_IN' ? 'PRODUCTION_OUT' : 'PRODUCTION_IN', refType: 'PRODUCTION_CANCEL', refId: id, refLineId: m.ref_line_id });
      } catch (e: any) { if (e?.constraint === 'stock_never_negative') throw new ConflictException('The finished stock from this batch has already moved or been sold, so it cannot be cancelled'); throw e; }
      await c.query(`UPDATE production_batches SET status='CANCELLED', cancel_reason=$2 WHERE id=$1`, [id, b.reason]);
      await audit(c, ctx, 'CANCEL', 'production_batches', id, { status: 'POSTED' }, { status: 'CANCELLED', reason: b.reason });
      return { id, status: 'CANCELLED' };
    });
  }
}
