import { BadRequestException, ConflictException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { Db, Ctx } from '../db/db.service';
import { Perm, Roles, hasPerm } from '../auth/guards';
import { ZodPipe, z, text, uuid, nonNegMoney, posQty, isoDate } from '../common/zod';
import { audit } from '../common/audit';

const itemSchema = z.object({
  name: text(120), kind: z.enum(['RAW', 'PACKAGING', 'FINISHED']), baseUnit: z.enum(['kg', 'l', 'pcs']),
  hsnCode: z.string().max(10).optional(), gstRate: z.number().min(0).max(100).default(0),
  allowLoose: z.boolean().default(false), shelfLifeDays: z.number().int().positive().optional(),
  trackBatch: z.boolean().default(false), minStock: z.number().min(0).default(0),
});
const itemPatch = itemSchema.partial().extend({ isActive: z.boolean().optional() }).strict();
const packSchema = z.object({ name: text(80), conversionQty: posQty, isLoose: z.boolean().default(false), sku: z.string().max(40).optional(), barcode: z.string().max(40).optional() });
const priceSchema = z.object({
  customerType: z.enum(['SHOP', 'INDIVIDUAL']).nullable().default(null),
  price: nonNegMoney, minPrice: nonNegMoney.optional(), maxDiscountPct: z.number().min(0).max(100).optional(), effectiveFrom: isoDate.optional(),
}).refine(v => v.minPrice === undefined || Number(v.minPrice) <= Number(v.price), { message: 'minPrice cannot exceed price', path: ['minPrice'] });
const packPatch = z.object({ name: text(80), sku: z.string().max(40), barcode: z.string().max(40), isActive: z.boolean() }).partial().strict();
const nameOnly = z.object({ name: text(100) });
export const VEHICLE_TYPES = ['Jeeto', 'Jeeto (Strong)', 'Ashok Leyland', 'Supro'] as const;
const vehicleSchema = z.object({ regNo: text(20), vehicleType: z.enum(VEHICLE_TYPES), description: z.string().max(200).optional() });
const vehiclePatch = z.object({ regNo: text(20), vehicleType: z.enum(VEHICLE_TYPES), description: z.string().max(200).nullable(), isActive: z.boolean() }).partial().strict();
const locationSchema = z.object({ name: text(100), type: z.enum(['WAREHOUSE', 'FACTORY', 'DEPOT', 'IN_TRANSIT', 'DAMAGED', 'EXPIRED', 'INSPECTION', 'WASTAGE']), areaId: uuid.optional() });

const colMap: Record<string, string> = { name: 'name', kind: 'kind', baseUnit: 'base_unit', hsnCode: 'hsn_code', gstRate: 'gst_rate', allowLoose: 'allow_loose',
  shelfLifeDays: 'shelf_life_days', trackBatch: 'track_batch', minStock: 'min_stock', isActive: 'is_active' };

@Roles('ADMIN', 'MANAGER')
@Controller()
export class MastersController {
  constructor(private db: Db) {}

  private strip(ctx: Ctx, r: any) { if (!hasPerm(ctx, 'reports.margins')) delete r.avg_cost; return r; }

  @Get('items') items(@Req() req: any, @Query('q') q?: string) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const { rows } = await c.query(
        `SELECT i.*, COALESCE((SELECT json_agg(to_jsonb(p) || jsonb_build_object('prices', COALESCE((SELECT jsonb_object_agg(COALESCE(t.customer_type,'ALL'), jsonb_build_object('price', t.price::text, 'min_price', t.min_price::text, 'since', t.effective_from))
            FROM (SELECT DISTINCT ON (x.customer_type) x.customer_type, x.price, x.min_price, x.effective_from FROM price_list_items x WHERE x.pack_id=p.id AND x.effective_from <= biz_today() ORDER BY x.customer_type, x.effective_from DESC, x.created_at DESC) t), '{}'::jsonb)) ORDER BY p.conversion_qty)
          FROM item_packs p WHERE p.item_id=i.id AND p.is_active),'[]') AS packs
         FROM items i WHERE ($1::text IS NULL OR i.name ILIKE '%'||$1||'%') ORDER BY i.name LIMIT 500`, [q?.slice(0, 50) ?? null]);
      return rows.map(r => this.strip(ctx, r));
    });
  }

  @Perm('masters.manage') @Post('items')
  create(@Req() req: any, @Body(new ZodPipe(itemSchema)) b: z.infer<typeof itemSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const { rows } = await c.query(
        `INSERT INTO items (business_id,name,kind,base_unit,hsn_code,gst_rate,allow_loose,shelf_life_days,track_batch,min_stock) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [ctx.businessId, b.name, b.kind, b.baseUnit, b.hsnCode ?? null, b.gstRate, b.allowLoose, b.shelfLifeDays ?? null, b.trackBatch, b.minStock]);
      await audit(c, ctx, 'CREATE', 'items', rows[0].id, null, rows[0]);
      return this.strip(ctx, rows[0]);
    });
  }

  @Perm('masters.manage') @Patch('items/:id')
  update(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(itemPatch)) b: z.infer<typeof itemPatch>) {
    const ctx: Ctx = req.ctx;
    const keys = Object.keys(b).filter(k => colMap[k]);
    if (!keys.length) return this.db.tx(ctx, async c => (await c.query('SELECT * FROM items WHERE id=$1', [id])).rows[0]);
    return this.db.tx(ctx, async c => {
      const old = (await c.query('SELECT * FROM items WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!old) throw new NotFoundException();
      const set = keys.map((k, i) => `${colMap[k]}=$${i + 2}`).join(',');       // column names come from a fixed whitelist, never user input
      const { rows } = await c.query(`UPDATE items SET ${set}, updated_at=now() WHERE id=$1 RETURNING *`, [id, ...keys.map(k => (b as any)[k])]);
      await audit(c, ctx, 'UPDATE', 'items', id, old, rows[0]);
      return this.strip(ctx, rows[0]);
    });
  }

  @Perm('masters.manage') @Patch('packs/:id')
  updatePack(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(packPatch)) b: z.infer<typeof packPatch>) {
    const ctx: Ctx = req.ctx; const keys = Object.keys(b);
    if (!keys.length) throw new BadRequestException('Nothing to update');
    const cm: Record<string, string> = { name: 'name', sku: 'sku', barcode: 'barcode', isActive: 'is_active' };
    return this.db.tx(ctx, async c => {
      const old = (await c.query('SELECT * FROM item_packs WHERE id=$1 FOR UPDATE', [id])).rows[0]; if (!old) throw new NotFoundException();
      const { rows } = await c.query(`UPDATE item_packs SET ${keys.map((k, i) => `${cm[k]}=$${i + 2}`).join(',')} WHERE id=$1 RETURNING *`, [id, ...keys.map(k => { const v = (b as any)[k]; return v === '' ? null : v; })]);
      await audit(c, ctx, 'UPDATE', 'item_packs', id, old, rows[0]);
      return rows[0];
    });
  }

  @Perm('masters.manage') @Post('items/:id/packs')
  addPack(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(packSchema)) b: z.infer<typeof packSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const item = (await c.query('SELECT allow_loose FROM items WHERE id=$1', [id])).rows[0];
      if (!item) throw new NotFoundException();
      if (b.isLoose && !item.allow_loose) throw new BadRequestException('This item does not allow loose sales');
      const conv = b.isLoose ? '1' : b.conversionQty;
      const { rows } = await c.query(`INSERT INTO item_packs (business_id,item_id,name,conversion_qty,is_loose,sku,barcode) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [ctx.businessId, id, b.name, conv, b.isLoose, b.sku ?? null, b.barcode ?? null]);
      await audit(c, ctx, 'CREATE', 'item_packs', rows[0].id, null, rows[0]);
      return rows[0];
    });
  }

  @Perm('prices.manage') @Post('packs/:id/prices')
  setPrice(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(priceSchema)) b: z.infer<typeof priceSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      if (!(await c.query('SELECT 1 FROM item_packs WHERE id=$1', [id])).rowCount) throw new NotFoundException();
      const { rows } = await c.query(
        `INSERT INTO price_list_items (business_id,pack_id,customer_type,price,min_price,max_discount_pct,effective_from,created_by) VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7::date,current_date),$8) RETURNING *`,
        [ctx.businessId, id, b.customerType, b.price, b.minPrice ?? null, b.maxDiscountPct ?? null, b.effectiveFrom ?? null, ctx.userId]);
      await audit(c, ctx, 'PRICE_SET', 'price_list_items', rows[0].id, null, rows[0]);   // price history is append-only: a new row, never an edit
      return rows[0];
    });
  }
  @Get('packs/:id/prices') prices(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(req.ctx, async c => (await c.query('SELECT * FROM price_list_items WHERE pack_id=$1 ORDER BY effective_from DESC, created_at DESC LIMIT 100', [id])).rows);
  }

  @Get('drivers') drivers(@Req() req: any) { return this.db.tx(req.ctx, async c => (await c.query(`SELECT id, name, phone FROM users WHERE role='DRIVER' AND is_active ORDER BY name`)).rows); }

  // ---- areas / vehicles / locations ----
  @Get('areas') areas(@Req() req: any) { return this.db.tx(req.ctx, async c => (await c.query('SELECT * FROM areas ORDER BY name')).rows); }
  @Perm('masters.manage') @Post('areas')
  addArea(@Req() req: any, @Body(new ZodPipe(nameOnly)) b: z.infer<typeof nameOnly>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const { rows } = await c.query('INSERT INTO areas (business_id,name) VALUES ($1,$2) RETURNING *', [ctx.businessId, b.name]);
      await audit(c, ctx, 'CREATE', 'areas', rows[0].id, null, rows[0]); return rows[0];
    });
  }
  @Perm('masters.manage') @Patch('areas/:id')
  editArea(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(z.object({ name: text(100), isActive: z.boolean() }).partial().strict())) b: { name?: string; isActive?: boolean }) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const old = (await c.query('SELECT * FROM areas WHERE id=$1 FOR UPDATE', [id])).rows[0]; if (!old) throw new NotFoundException('Area not found');
      if (b.isActive === false && old.is_active && (await c.query(`SELECT 1 FROM trip_areas ta JOIN trips t ON t.id=ta.trip_id WHERE ta.area_id=$1 AND t.status NOT IN ('COMPLETED','CANCELLED') LIMIT 1`, [id])).rowCount) throw new ConflictException('This area is on an open trip. Finish or cancel the trip first.');
      const a = (await c.query('UPDATE areas SET name=$2, is_active=$3 WHERE id=$1 RETURNING *', [id, b.name ?? old.name, b.isActive ?? old.is_active])).rows[0];
      await audit(c, ctx, 'UPDATE', 'areas', id, old, a); return a;
    });
  }
  @Get('locations') locations(@Req() req: any) { return this.db.tx(req.ctx, async c => (await c.query('SELECT * FROM locations ORDER BY type, name')).rows); }
  @Perm('masters.manage') @Post('locations')
  addLocation(@Req() req: any, @Body(new ZodPipe(locationSchema)) b: z.infer<typeof locationSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const { rows } = await c.query('INSERT INTO locations (business_id,name,type,area_id) VALUES ($1,$2,$3,$4) RETURNING *', [ctx.businessId, b.name, b.type, b.areaId ?? null]);
      await audit(c, ctx, 'CREATE', 'locations', rows[0].id, null, rows[0]); return rows[0];
    });
  }
  @Get('vehicle-types') vehicleTypes() { return VEHICLE_TYPES; }
  @Get('vehicles') vehicles(@Req() req: any) { return this.db.tx(req.ctx, async c => (await c.query('SELECT v.*, l.id AS location_id FROM vehicles v LEFT JOIN locations l ON l.vehicle_id=v.id ORDER BY reg_no')).rows); }
  /** A vehicle is a stock location: creating one creates its VEHICLE location in the same transaction. */
  @Perm('masters.manage') @Post('vehicles')
  addVehicle(@Req() req: any, @Body(new ZodPipe(vehicleSchema)) b: z.infer<typeof vehicleSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const v = (await c.query('INSERT INTO vehicles (business_id,reg_no,vehicle_type,description) VALUES ($1,$2,$3,$4) RETURNING *', [ctx.businessId, b.regNo.toUpperCase(), b.vehicleType, b.description ?? null])).rows[0];
      const l = (await c.query(`INSERT INTO locations (business_id,name,type,vehicle_id) VALUES ($1,$2,'VEHICLE',$3) RETURNING id`, [ctx.businessId, `${b.vehicleType} ${v.reg_no}`, v.id])).rows[0];
      await audit(c, ctx, 'CREATE', 'vehicles', v.id, null, v);
      return { ...v, location_id: l.id };
    });
  }

  /** Edit a vehicle, or retire it (isActive=false). Vehicles are never deleted: trips, stock and expenses refer to them. */
  @Perm('masters.manage') @Patch('vehicles/:id')
  editVehicle(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(vehiclePatch)) b: z.infer<typeof vehiclePatch>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const old = (await c.query('SELECT * FROM vehicles WHERE id=$1 FOR UPDATE', [id])).rows[0]; if (!old) throw new NotFoundException('Vehicle not found');
      const loc = (await c.query(`SELECT id FROM locations WHERE vehicle_id=$1 FOR UPDATE`, [id])).rows[0];
      if (b.isActive === false && old.is_active) {
        if (loc && (await c.query('SELECT 1 FROM stock_balances WHERE location_id=$1 AND qty>0 LIMIT 1', [loc.id])).rowCount) throw new ConflictException('This vehicle still has stock on it. Unload it before removing the vehicle.');
        if (loc && (await c.query(`SELECT 1 FROM trips WHERE vehicle_location_id=$1 AND status NOT IN ('COMPLETED','CANCELLED') LIMIT 1`, [loc.id])).rowCount) throw new ConflictException('This vehicle is on an open trip. Finish or cancel the trip first.');
      }
      const v = (await c.query(
        'UPDATE vehicles SET reg_no=$2, vehicle_type=$3, description=$4, is_active=$5 WHERE id=$1 RETURNING *',
        [id, b.regNo !== undefined ? b.regNo.toUpperCase() : old.reg_no, b.vehicleType ?? old.vehicle_type, b.description !== undefined ? b.description : old.description, b.isActive ?? old.is_active])).rows[0];
      if (loc) await c.query('UPDATE locations SET name=$2, is_active=$3 WHERE id=$1', [loc.id, `${v.vehicle_type ?? 'Vehicle'} ${v.reg_no}`, v.is_active]);
      await audit(c, ctx, 'UPDATE', 'vehicles', id, old, v);
      return { ...v, location_id: loc?.id ?? null };
    });
  }
}
