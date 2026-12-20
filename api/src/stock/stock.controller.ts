import { BadRequestException, Body, Controller, Get, Put, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Db, Ctx } from '../db/db.service';
import { Perm, Roles, hasPerm } from '../auth/guards';
import { ZodPipe, z, text, uuid, posQty, qty, nonNegRate, isoDate } from '../common/zod';
import { audit } from '../common/audit';
import { StockService } from './stock.service';

const adjSchema = z.object({
  locationId: uuid, itemId: uuid, qtyDelta: qty.refine(v => Number(v) !== 0, 'cannot be 0'),
  reason: z.enum(['OPENING', 'DAMAGE', 'EXPIRY', 'WASTAGE', 'ADJUSTMENT']), note: text(300),
  unitCost: nonNegRate.optional(), batchId: uuid.optional(), batchNo: z.string().max(40).optional(), mfgDate: isoDate.optional(), expiryDate: isoDate.optional(),
});
const transferSchema = z.object({
  fromLocationId: uuid, toLocationId: uuid, notes: z.string().max(300).optional(),
  lines: z.array(z.object({ itemId: uuid, batchId: uuid.optional(), qty: posQty })).min(1).max(100),
});
const areaMinSchema = z.object({ locationId: uuid, itemId: uuid, minQty: z.string().regex(/^\d{1,11}(\.\d{1,3})?$/, 'Enter a quantity such as 25 or 12.5') }).strict();
const receiveSchema = z.object({ lines: z.array(z.object({ lineId: uuid, qtyReceived: qty.refine(v => Number(v) >= 0, 'must be 0 or more'), remarks: z.string().max(200).optional() })).optional() });

@Roles('ADMIN', 'MANAGER')
@Controller('stock')
export class StockController {
  constructor(private db: Db, private stock: StockService) {}

  @Get('on-hand')
  onHand(@Req() req: any, @Query('itemId') itemId?: string, @Query('locationId') locationId?: string) {
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT b.item_id, i.name AS item, i.base_unit, i.min_stock, b.location_id, l.name AS location, b.batch_id, bt.batch_no, bt.expiry_date, b.qty
       FROM stock_balances b JOIN items i ON i.id=b.item_id JOIN locations l ON l.id=b.location_id LEFT JOIN batches bt ON bt.id=b.batch_id
       WHERE b.qty<>0 AND ($1::uuid IS NULL OR b.item_id=$1) AND ($2::uuid IS NULL OR b.location_id=$2)
       ORDER BY i.name, l.name, bt.expiry_date NULLS LAST LIMIT 1000`, [uuidOrNull(itemId), uuidOrNull(locationId)])).rows);
  }

  /** Minimum stock per location (area depot, warehouse, vehicle) with what is there now, so low areas stand out. */
  @Get('area-minimums')
  areaMins(@Req() req: any) {
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT m.location_id, l.name AS location, m.item_id, i.name AS item, i.base_unit, m.min_qty::text,
              COALESCE((SELECT SUM(b.qty) FROM stock_balances b WHERE b.location_id=m.location_id AND b.item_id=m.item_id),0)::text AS qty,
              COALESCE((SELECT SUM(b.qty) FROM stock_balances b WHERE b.location_id=m.location_id AND b.item_id=m.item_id),0) < m.min_qty AS low
       FROM location_min_stock m JOIN locations l ON l.id=m.location_id JOIN items i ON i.id=m.item_id WHERE l.is_active ORDER BY low DESC, l.name, i.name`)).rows);
  }
  /** Set (or with minQty 0, clear) the minimum of one item at one location. */
  @Perm('masters.manage') @Put('area-minimums')
  setAreaMin(@Req() req: any, @Body(new ZodPipe(areaMinSchema)) b: z.infer<typeof areaMinSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      if (!(await c.query('SELECT 1 FROM locations WHERE id=$1 AND is_active', [b.locationId])).rowCount) throw new BadRequestException('Unknown location');
      if (!(await c.query('SELECT 1 FROM items WHERE id=$1', [b.itemId])).rowCount) throw new BadRequestException('Unknown item');
      if (Number(b.minQty) === 0) await c.query('DELETE FROM location_min_stock WHERE location_id=$1 AND item_id=$2', [b.locationId, b.itemId]);
      else await c.query(`INSERT INTO location_min_stock (business_id,location_id,item_id,min_qty,updated_by) VALUES ($1,$2,$3,$4,$5)
                          ON CONFLICT (location_id,item_id) DO UPDATE SET min_qty=EXCLUDED.min_qty, updated_by=EXCLUDED.updated_by, updated_at=now()`, [ctx.businessId, b.locationId, b.itemId, b.minQty, ctx.userId]);
      await audit(c, ctx, 'SET_AREA_MIN', 'location_min_stock', b.locationId, null, b); return { ok: true };
    });
  }

  @Get('movements')
  movements(@Req() req: any, @Query('itemId') itemId?: string, @Query('locationId') locationId?: string, @Query('limit') limit = '100') {
    const lim = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500);
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT m.id, m.moved_at, i.name AS item, l.name AS location, m.qty, m.reason, m.ref_type, m.ref_id, m.batch_id
       FROM stock_movements m JOIN items i ON i.id=m.item_id JOIN locations l ON l.id=m.location_id
       WHERE ($1::uuid IS NULL OR m.item_id=$1) AND ($2::uuid IS NULL OR m.location_id=$2) ORDER BY m.id DESC LIMIT $3`,
      [uuidOrNull(itemId), uuidOrNull(locationId), lim])).rows);
  }

  /** Proves the cache equals the ledger. Must always return []. */
  @Roles('ADMIN') @Get('reconcile')
  reconcile(@Req() req: any) {
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT COALESCE(v.item_id,b.item_id) item_id, COALESCE(v.location_id,b.location_id) location_id, v.qty AS ledger_qty, b.qty AS cached_qty
       FROM v_stock_on_hand v FULL JOIN stock_balances b ON b.item_id=v.item_id AND b.location_id=v.location_id AND b.batch_id IS NOT DISTINCT FROM v.batch_id
       WHERE COALESCE(v.qty,0) <> COALESCE(b.qty,0)`)).rows);
  }

  @Perm('stock.adjust') @Post('adjustments')
  adjust(@Req() req: any, @Body(new ZodPipe(adjSchema)) b: z.infer<typeof adjSchema>) {
    const ctx: Ctx = req.ctx;
    const d = Number(b.qtyDelta);
    if (b.reason === 'OPENING' && d < 0) throw new BadRequestException('Opening stock must be positive');
    if (['DAMAGE', 'EXPIRY', 'WASTAGE'].includes(b.reason) && d > 0) throw new BadRequestException(`${b.reason} write-offs must be negative`);
    return this.db.tx(ctx, async c => {
      const item = await this.stock.getItem(c, b.itemId, true);
      await this.stock.getLocation(c, b.locationId);
      const batchId = await this.stock.resolveBatch(c, ctx, item, b, d > 0);
      const id = randomUUID();
      const adjNo = (await c.query(`SELECT next_doc_no($1,'ADJ','ADJ')`, [ctx.businessId])).rows[0].next_doc_no;
      if (d > 0 && b.unitCost) await this.stock.applyAvgCost(c, item.id, b.qtyDelta, b.unitCost);
      await this.stock.post(c, ctx, { itemId: item.id, locationId: b.locationId, batchId, qty: b.qtyDelta, unitCost: b.unitCost, reason: b.reason, refType: 'ADJUSTMENT', refId: id, refLineId: id });
      await c.query(`INSERT INTO stock_adjustments (id,business_id,adj_no,location_id,item_id,batch_id,qty_delta,reason,note,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [id, ctx.businessId, adjNo, b.locationId, item.id, batchId, b.qtyDelta, b.reason, b.note, ctx.userId]);
      await audit(c, ctx, 'STOCK_ADJUST', 'stock_adjustments', id, null, { adjNo, ...b });
      return { id, adjNo };
    });
  }

  // ---------- transfers: dispatch -> in transit -> receive ----------
  @Perm('stock.transfer') @Post('transfers')
  dispatch(@Req() req: any, @Body(new ZodPipe(transferSchema)) b: z.infer<typeof transferSchema>) {
    const ctx: Ctx = req.ctx;
    if (b.fromLocationId === b.toLocationId) throw new BadRequestException('Source and destination must differ');
    return this.db.tx(ctx, async c => {
      await this.stock.getLocation(c, b.fromLocationId); await this.stock.getLocation(c, b.toLocationId);
      const transit = await this.stock.locationByType(c, 'IN_TRANSIT');
      const id = randomUUID();
      const no = (await c.query(`SELECT next_doc_no($1,'TRF','TRF')`, [ctx.businessId])).rows[0].next_doc_no;
      await c.query(`INSERT INTO stock_transfers (id,business_id,transfer_no,from_location,to_location,transit_location,dispatched_by,notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, ctx.businessId, no, b.fromLocationId, b.toLocationId, transit.id, ctx.userId, b.notes ?? null]);
      for (const l of b.lines) {
        const item = await this.stock.getItem(c, l.itemId);
        const batchId = await this.stock.resolveBatch(c, ctx, item, { batchId: l.batchId }, false);
        const lineId = randomUUID();
        await c.query(`INSERT INTO stock_transfer_lines (id,transfer_id,item_id,batch_id,qty_sent) VALUES ($1,$2,$3,$4,$5)`, [lineId, id, l.itemId, batchId, l.qty]);
        const base = { itemId: l.itemId, batchId, refType: 'TRANSFER_DISPATCH', refId: id, refLineId: lineId };
        await this.stock.post(c, ctx, { ...base, locationId: b.fromLocationId, qty: `-${l.qty}`, reason: 'TRANSFER_OUT' });
        await this.stock.post(c, ctx, { ...base, locationId: transit.id, qty: l.qty, reason: 'TRANSFER_IN' });
      }
      await audit(c, ctx, 'TRANSFER_DISPATCH', 'stock_transfers', id, null, { no, ...b });
      return { id, transferNo: no };
    });
  }

  @Perm('stock.transfer') @Post('transfers/:id/receive')
  receive(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(receiveSchema)) b: z.infer<typeof receiveSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      // single-winner status flip: a double-click / retry cannot receive twice
      const t = (await c.query(`UPDATE stock_transfers SET status='RECEIVED', received_by=$2, received_at=now() WHERE id=$1 AND status='DISPATCHED' RETURNING *`, [id, ctx.userId])).rows[0];
      if (!t) throw new BadRequestException('Transfer not found or not awaiting receipt');
      const lines = (await c.query('SELECT * FROM stock_transfer_lines WHERE transfer_id=$1', [id])).rows;
      const given = new Map((b.lines ?? []).map(l => [l.lineId, l]));
      for (const g of given.keys()) if (!lines.some(l => l.id === g)) throw new BadRequestException('Unknown transfer line');
      const damaged = await this.stock.locationByType(c, 'DAMAGED').catch(() => null);
      for (const l of lines) {
        const g = given.get(l.id);
        const recv = g ? g.qtyReceived : l.qty_sent;
        if (Number(recv) > Number(l.qty_sent)) throw new BadRequestException('Cannot receive more than was sent');
        const short = (await c.query('SELECT ($1::numeric - $2::numeric)::text AS s', [l.qty_sent, recv])).rows[0].s as string;
        await c.query('UPDATE stock_transfer_lines SET qty_received=$2, remarks=$3 WHERE id=$1', [l.id, recv, g?.remarks ?? null]);
        const base = { itemId: l.item_id, batchId: l.batch_id, refType: 'TRANSFER_RECEIVE', refId: id, refLineId: l.id };
        await this.stock.post(c, ctx, { ...base, locationId: t.transit_location, qty: `-${l.qty_sent}`, reason: 'TRANSFER_OUT' });
        if (Number(recv) > 0) await this.stock.post(c, ctx, { ...base, locationId: t.to_location, qty: String(recv), reason: 'TRANSFER_IN' });
        if (Number(short) > 0) {   // shortfall is never silently lost: it lands in Damaged so the books still balance
          if (!damaged) throw new BadRequestException('Configure a DAMAGED location before receiving short');
          await this.stock.post(c, ctx, { ...base, locationId: damaged.id, qty: short, reason: 'DAMAGE' });
        }
      }
      await audit(c, ctx, 'TRANSFER_RECEIVE', 'stock_transfers', id, { status: 'DISPATCHED' }, { status: 'RECEIVED', lines: b.lines ?? 'all received in full' });
      return { id, status: 'RECEIVED' };
    });
  }

  @Perm('stock.transfer') @Post('transfers/:id/cancel')
  cancel(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const t = (await c.query(`UPDATE stock_transfers SET status='CANCELLED' WHERE id=$1 AND status='DISPATCHED' RETURNING *`, [id])).rows[0];
      if (!t) throw new BadRequestException('Only a dispatched, unreceived transfer can be cancelled');
      for (const l of (await c.query('SELECT * FROM stock_transfer_lines WHERE transfer_id=$1', [id])).rows) {
        const base = { itemId: l.item_id, batchId: l.batch_id, refType: 'TRANSFER_CANCEL', refId: id, refLineId: l.id };
        await this.stock.post(c, ctx, { ...base, locationId: t.transit_location, qty: `-${l.qty_sent}`, reason: 'TRANSFER_OUT' });
        await this.stock.post(c, ctx, { ...base, locationId: t.from_location, qty: l.qty_sent, reason: 'TRANSFER_IN' });
      }
      await audit(c, ctx, 'TRANSFER_CANCEL', 'stock_transfers', id, { status: 'DISPATCHED' }, { status: 'CANCELLED' });
      return { id, status: 'CANCELLED' };
    });
  }

  @Get('transfers')
  list(@Req() req: any) {
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT t.*, f.name AS from_name, d.name AS to_name,
        (SELECT json_agg(json_build_object('id',l.id,'item',i.name,'qty_sent',l.qty_sent,'qty_received',l.qty_received)) FROM stock_transfer_lines l JOIN items i ON i.id=l.item_id WHERE l.transfer_id=t.id) AS lines
       FROM stock_transfers t JOIN locations f ON f.id=t.from_location JOIN locations d ON d.id=t.to_location ORDER BY t.dispatched_at DESC LIMIT 100`)).rows);
  }
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function uuidOrNull(v?: string) { if (!v) return null; if (!UUID_RE.test(v)) throw new BadRequestException('Invalid id'); return v; }
