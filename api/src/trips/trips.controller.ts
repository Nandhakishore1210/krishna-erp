import { BadRequestException, ConflictException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Db, Ctx } from '../db/db.service';
import { Perm, Roles } from '../auth/guards';
import { ZodPipe, z, uuid, posQty, nonNegQty, isoDate } from '../common/zod';
import { audit } from '../common/audit';
import { StockService, allocateFifo } from '../stock/stock.service';
import { toMilli, fromMilli } from '../common/decimal';

const tripSchema = z.object({
  driverId: uuid, tripDate: isoDate, vehicleLocationId: uuid, sourceLocationId: uuid, areaIds: z.array(uuid).min(1).max(20),
  customerIds: z.array(uuid).max(200).optional(), destinationText: z.string().max(200).optional(), instructions: z.string().max(500).optional(),
  plannedStart: z.string().datetime({ offset: true }).optional(),
});
const loadSchema = z.object({ lines: z.array(z.object({ itemId: uuid, qty: posQty })).min(1).max(60) });
const reassignSchema = z.object({ driverId: uuid.optional(), vehicleLocationId: uuid.optional() }).strict().refine(v => v.driverId || v.vehicleLocationId, 'Choose a new driver or vehicle');
const closeSchema = z.object({ unloadToLocationId: uuid.optional(), counts: z.array(z.object({ itemId: uuid, qty: nonNegQty })).max(60).optional() }).strict();

@Roles('ADMIN', 'MANAGER')
@Controller('trips')
export class TripsController {
  constructor(private db: Db, private stock: StockService) {}

  @Perm('trips.manage') @Post()
  create(@Req() req: any, @Body(new ZodPipe(tripSchema)) b: z.infer<typeof tripSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const drv = (await c.query(`SELECT id FROM users WHERE id=$1 AND role='DRIVER' AND is_active`, [b.driverId])).rows[0];
      if (!drv) throw new BadRequestException('Driver not found or inactive');
      await this.stock.getLocation(c, b.vehicleLocationId, ['VEHICLE']);
      await this.stock.getLocation(c, b.sourceLocationId, ['WAREHOUSE', 'FACTORY', 'DEPOT']);
      const ar = await c.query('SELECT count(*)::int n FROM areas WHERE id = ANY($1::uuid[]) AND is_active', [b.areaIds]);
      if (ar.rows[0].n !== new Set(b.areaIds).size) throw new BadRequestException('One or more areas are invalid');
      const id = randomUUID();
      const seq = (await c.query('SELECT COALESCE(max(sequence),0)+1 AS s FROM trips WHERE driver_id=$1 AND trip_date=$2', [b.driverId, b.tripDate])).rows[0].s;
      const no = (await c.query(`SELECT next_doc_no($1,'TRIP','TRIP',$2::date)`, [ctx.businessId, b.tripDate])).rows[0].next_doc_no;
      await c.query(
        `INSERT INTO trips (id,business_id,trip_no,trip_date,sequence,driver_id,vehicle_location_id,source_location_id,destination_text,instructions,planned_start,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [id, ctx.businessId, no, b.tripDate, seq, b.driverId, b.vehicleLocationId, b.sourceLocationId, b.destinationText ?? null, b.instructions ?? null, b.plannedStart ?? null, ctx.userId]);
      let ao = 1; for (const a of new Set(b.areaIds)) await c.query('INSERT INTO trip_areas (trip_id,area_id,visit_order) VALUES ($1,$2,$3)', [id, a, ao++]);   // visit order = the order the manager picked
      let order = 1; for (const cu of b.customerIds ?? []) await c.query('INSERT INTO trip_customers (trip_id,customer_id,visit_order) VALUES ($1,$2,$3)', [id, cu, order++]);
      await audit(c, ctx, 'CREATE', 'trips', id, null, { no, ...b });
      return { id, tripNo: no, sequence: seq };
    });
  }

  @Get() list(@Req() req: any, @Query('date') date?: string) {
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequestException('date must be YYYY-MM-DD');
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT t.id, t.trip_no, t.trip_date::text, t.sequence, t.status, t.destination_text, d.name AS driver, v.name AS vehicle,
        (SELECT json_agg(a.name ORDER BY ta.visit_order, a.name) FROM trip_areas ta JOIN areas a ON a.id=ta.area_id WHERE ta.trip_id=t.id) AS areas
       FROM trips t JOIN users d ON d.id=t.driver_id JOIN locations v ON v.id=t.vehicle_location_id
       WHERE ($1::date IS NULL OR t.trip_date=$1) ORDER BY t.trip_date DESC, t.sequence LIMIT 200`, [date ?? null])).rows);
  }

  @Get(':id') one(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(req.ctx, async c => {
      const t = (await c.query(`SELECT t.*, t.trip_date::text AS trip_date_s, d.name AS driver FROM trips t JOIN users d ON d.id=t.driver_id WHERE t.id=$1`, [id])).rows[0];
      if (!t) throw new NotFoundException();
      t.reconciliation = (await c.query(
        `SELECT r.item_id, i.name AS item, i.base_unit, r.loaded, r.sold, r.sale_reversed, r.unloaded, r.lost, r.closing FROM v_trip_reconciliation r JOIN items i ON i.id=r.item_id WHERE r.trip_id=$1 ORDER BY i.name`, [id])).rows;
      t.sales = (await c.query(
        `SELECT count(*) FILTER (WHERE status='POSTED')::int AS invoices, COALESCE(sum(grand_total) FILTER (WHERE status='POSTED'),0) AS invoiced FROM invoices WHERE trip_id=$1`, [id])).rows[0];
      t.collected = (await c.query(
        `SELECT mode, COALESCE(sum(amount),0) AS amount FROM customer_payments WHERE trip_id=$1 AND status='POSTED' GROUP BY mode`, [id])).rows;
      return t;
    });
  }

  /** Loads stock from the source location onto the vehicle, oldest expiry first. Extra loads later are just more TRIP_LOAD movements. */
  @Perm('trips.manage') @Post(':id/load')
  load(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(loadSchema)) b: z.infer<typeof loadSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const t = (await c.query('SELECT * FROM trips WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!t) throw new NotFoundException();
      if (['COMPLETED', 'CANCELLED'].includes(t.status)) throw new BadRequestException(`Trip is ${t.status}`);
      const loaded: any[] = [];
      for (const l of b.lines) {
        const item = await this.stock.getItem(c, l.itemId);
        const allocs = await allocateFifo(c, l.itemId, t.source_location_id, l.qty, new Date().toISOString().slice(0, 10));
        if (!allocs) throw new ConflictException(`Insufficient stock of ${item.name} at the source location`);
        for (const a of allocs) {
          const lineId = randomUUID();
          const base = { itemId: l.itemId, batchId: a.batchId, refType: 'TRIP_LOAD', refId: id, refLineId: lineId, tripId: id, reason: 'TRIP_LOAD' };
          await this.stock.post(c, ctx, { ...base, locationId: t.source_location_id, qty: `-${a.qty}` });
          await this.stock.post(c, ctx, { ...base, locationId: t.vehicle_location_id, qty: a.qty });
          loaded.push({ item: item.name, batchId: a.batchId, qty: a.qty });
        }
      }
      if (t.status === 'ASSIGNED') await c.query(`UPDATE trips SET status='STOCK_LOADED' WHERE id=$1`, [id]);
      await audit(c, ctx, 'TRIP_LOAD', 'trips', id, null, loaded);
      return { id, loaded };
    });
  }

  /** Close: unsold stock goes back to a warehouse (or stays on the vehicle for the next trip if no destination is given). */
  @Perm('trips.manage') @Post(':id/close')
  close(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(closeSchema)) b: z.infer<typeof closeSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const t = (await c.query(`UPDATE trips SET status='COMPLETED', completed_at=now() WHERE id=$1 AND status IN ('STOCK_LOADED','STARTED','IN_PROGRESS') RETURNING *`, [id])).rows[0];
      if (!t) throw new BadRequestException('Trip not found or not in a closable state');
      const unloaded: any[] = [], shortages: any[] = [];
      if (b.counts && !b.unloadToLocationId) throw new BadRequestException('Choose where the counted stock is unloaded to');
      if (b.unloadToLocationId) {
        await this.stock.getLocation(c, b.unloadToLocationId, ['WAREHOUSE', 'FACTORY', 'DEPOT']);
        // what this trip still holds on the vehicle, capped by what is physically there (earliest expiry first)
        const rows = (await c.query(
          `SELECT m.item_id, m.batch_id, SUM(m.qty)::text AS remaining, COALESCE(b.qty,0)::text AS on_vehicle, i.name AS item
           FROM stock_movements m JOIN items i ON i.id=m.item_id LEFT JOIN batches bt ON bt.id=m.batch_id
           LEFT JOIN stock_balances b ON b.item_id=m.item_id AND b.location_id=m.location_id AND b.batch_id IS NOT DISTINCT FROM m.batch_id
           WHERE m.trip_id=$1 AND m.location_id=$2 GROUP BY m.item_id, m.batch_id, b.qty, i.name, bt.expiry_date HAVING SUM(m.qty) > 0 ORDER BY bt.expiry_date NULLS LAST`, [id, t.vehicle_location_id])).rows;
        // physical count per item (optional): what was actually found on the vehicle. Anything missing is a shortage, written off to Wastage.
        const counted = new Map<string, bigint>();
        if (b.counts) {
          for (const k of b.counts) counted.set(k.itemId, toMilli(k.qty));
          for (const itemId of new Set(rows.map((r: any) => r.item_id))) if (!counted.has(itemId)) throw new BadRequestException(`Enter the counted quantity for ${rows.find((r: any) => r.item_id === itemId).item}`);
        }
        const wastage = b.counts ? await this.stock.locationByType(c, 'WASTAGE') : null;
        for (const r of rows) {
          const q = toMilli(r.remaining) < toMilli(r.on_vehicle) ? r.remaining : r.on_vehicle;
          if (toMilli(q) <= 0n) continue;
          let unload = toMilli(q), short = 0n;
          if (counted.has(r.item_id)) { const left = counted.get(r.item_id)!; unload = left < unload ? left : unload; short = toMilli(q) - unload; counted.set(r.item_id, left - unload); }
          const base = { itemId: r.item_id, batchId: r.batch_id, tripId: id };
          if (unload > 0n) {
            const lineId = randomUUID();
            await this.stock.post(c, ctx, { ...base, refType: 'TRIP_UNLOAD', refId: id, refLineId: lineId, reason: 'TRIP_UNLOAD', locationId: t.vehicle_location_id, qty: `-${fromMilli(unload)}` });
            await this.stock.post(c, ctx, { ...base, refType: 'TRIP_UNLOAD', refId: id, refLineId: lineId, reason: 'TRIP_UNLOAD', locationId: b.unloadToLocationId, qty: fromMilli(unload) });
            unloaded.push({ itemId: r.item_id, qty: fromMilli(unload) });
          }
          if (short > 0n) {
            const lineId = randomUUID();
            await this.stock.post(c, ctx, { ...base, refType: 'TRIP_SHORTAGE', refId: id, refLineId: lineId, reason: 'WASTAGE', locationId: t.vehicle_location_id, qty: `-${fromMilli(short)}` });
            await this.stock.post(c, ctx, { ...base, refType: 'TRIP_SHORTAGE', refId: id, refLineId: lineId, reason: 'WASTAGE', locationId: wastage!.id, qty: fromMilli(short) });
            shortages.push({ item: r.item, itemId: r.item_id, qty: fromMilli(short) });
          }
        }
        for (const [itemId, left] of counted) if (left > 0n) throw new ConflictException('You counted more than the ledger shows on the vehicle. Correct the stock with an adjustment first.');
      }
      await audit(c, ctx, 'TRIP_CLOSE', 'trips', id, { status: t.status }, { status: 'COMPLETED', unloaded, shortages });
      return { id, status: 'COMPLETED', unloaded, shortages };
    });
  }

  @Perm('trips.manage') @Post(':id/cancel')
  cancel(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const t = (await c.query(`UPDATE trips SET status='CANCELLED' WHERE id=$1 AND status='ASSIGNED' RETURNING id`, [id])).rows[0];
      if (!t) throw new BadRequestException('Only a trip with no stock loaded can be cancelled; close it instead');
      await audit(c, ctx, 'TRIP_CANCEL', 'trips', id, null, null);
      return { id, status: 'CANCELLED' };
    });
  }

  /** Hand a trip that has not started to another driver or vehicle. A vehicle with stock already loaded on it cannot be swapped: unload first. */
  @Perm('trips.manage') @Post(':id/reassign')
  reassign(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reassignSchema)) b: z.infer<typeof reassignSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const t = (await c.query('SELECT * FROM trips WHERE id=$1 FOR UPDATE', [id])).rows[0]; if (!t) throw new NotFoundException();
      if (!['ASSIGNED', 'STOCK_LOADED'].includes(t.status)) throw new BadRequestException('Only a trip that has not started can be reassigned');
      if (b.driverId) { if (!(await c.query(`SELECT 1 FROM users WHERE id=$1 AND role='DRIVER' AND is_active`, [b.driverId])).rowCount) throw new BadRequestException('Driver not found or inactive'); }
      if (b.vehicleLocationId && b.vehicleLocationId !== t.vehicle_location_id) {
        if (t.status !== 'ASSIGNED') throw new ConflictException('Stock is already loaded on this vehicle. Unload it before changing the vehicle.');
        await this.stock.getLocation(c, b.vehicleLocationId, ['VEHICLE']);
      }
      const seq = b.driverId && b.driverId !== t.driver_id ? (await c.query('SELECT COALESCE(max(sequence),0)+1 AS s FROM trips WHERE driver_id=$1 AND trip_date=$2', [b.driverId, t.trip_date])).rows[0].s : t.sequence;
      const n = (await c.query('UPDATE trips SET driver_id=$2, vehicle_location_id=$3, sequence=$4 WHERE id=$1 RETURNING driver_id, vehicle_location_id', [id, b.driverId ?? t.driver_id, b.vehicleLocationId ?? t.vehicle_location_id, seq])).rows[0];
      await audit(c, ctx, 'TRIP_REASSIGN', 'trips', id, { driver: t.driver_id, vehicle: t.vehicle_location_id }, { driver: n.driver_id, vehicle: n.vehicle_location_id });
      return { id, driverId: n.driver_id, vehicleLocationId: n.vehicle_location_id };
    });
  }
}
