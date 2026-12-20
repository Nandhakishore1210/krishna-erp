import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { Db, Ctx } from '../db/db.service';
import { Perm, Roles, hasPerm } from '../auth/guards';
import { ZodPipe, z, text, uuid, nonNegMoney } from '../common/zod';
import { audit } from '../common/audit';

const phone = z.string().regex(/^[0-9+]{8,15}$/, 'phone must be 8-15 digits');
const createSchema = z.object({
  type: z.enum(['SHOP', 'INDIVIDUAL']), name: text(120), ownerName: z.string().max(120).optional(), phone: phone.optional(),
  address: z.string().max(300).optional(), areaId: uuid, defaultDriverId: uuid.optional(), creditLimit: nonNegMoney.optional(),
});
const patchSchema = z.object({
  name: text(120), ownerName: z.string().max(120), phone: phone.or(z.literal('')), address: z.string().max(300), isActive: z.boolean(), defaultDriverId: uuid.nullable(), creditLimit: nonNegMoney, whatsappOptIn: z.boolean(),
}).partial().strict();
const col: Record<string, string> = { name: 'name', ownerName: 'owner_name', phone: 'phone', address: 'address', isActive: 'is_active', defaultDriverId: 'default_driver_id', whatsappOptIn: 'whatsapp_opt_in', creditLimit: 'credit_limit' };

@Roles('ADMIN', 'MANAGER')
@Controller('customers')
export class CustomersController {
  constructor(private db: Db) {}

  @Get() list(@Req() req: any, @Query('areaId') areaId?: string, @Query('q') q?: string) {
    if (areaId && !/^[0-9a-f-]{36}$/i.test(areaId)) throw new BadRequestException('Invalid areaId');
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT c.*, a.name AS area, o.outstanding FROM customers c JOIN areas a ON a.id=c.area_id LEFT JOIN v_customer_outstanding o ON o.customer_id=c.id
       WHERE ($1::uuid IS NULL OR c.area_id=$1) AND ($2::text IS NULL OR c.name ILIKE '%'||$2||'%' OR c.name_ta ILIKE '%'||$2||'%' OR c.phone LIKE '%'||$2||'%') ORDER BY c.name LIMIT 500`, [areaId ?? null, q?.slice(0, 50) ?? null])).rows);
  }

  @Perm('customers.manage') @Post()
  create(@Req() req: any, @Body(new ZodPipe(createSchema)) b: z.infer<typeof createSchema>) {
    const ctx: Ctx = req.ctx;
    if (b.creditLimit && Number(b.creditLimit) > 0 && !hasPerm(ctx, 'credit.override')) throw new BadRequestException('You are not allowed to set credit limits');
    return this.db.tx(ctx, async c => {
      const { rows } = await c.query(
        `INSERT INTO customers (business_id,type,name,owner_name,phone,address,area_id,default_driver_id,credit_limit) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [ctx.businessId, b.type, b.name, b.ownerName ?? null, b.phone ?? null, b.address ?? null, b.areaId, b.defaultDriverId ?? null, b.creditLimit ?? '0']);
      await audit(c, ctx, 'CREATE', 'customers', rows[0].id, null, rows[0]);
      return rows[0];
    });
  }

  @Perm('customers.manage') @Patch(':id')
  update(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(patchSchema)) b: z.infer<typeof patchSchema>) {
    const ctx: Ctx = req.ctx; const keys = Object.keys(b);
    if (!keys.length) throw new BadRequestException('Nothing to update');
    if (keys.includes('creditLimit') && !hasPerm(ctx, 'credit.override')) throw new BadRequestException('You are not allowed to change credit limits');
    return this.db.tx(ctx, async c => {
      const old = (await c.query('SELECT * FROM customers WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!old) throw new NotFoundException();
      const set = keys.map((k, i) => `${col[k]}=$${i + 2}`).join(',');                // whitelisted column names only
      const { rows } = await c.query(`UPDATE customers SET ${set}, updated_at=now() WHERE id=$1 RETURNING *`, [id, ...keys.map(k => { const v = (b as any)[k]; return v === '' && ['phone', 'ownerName', 'address'].includes(k) ? null : v; })]);
      if (keys.includes('whatsappOptIn')) await c.query('UPDATE customers SET whatsapp_opt_in_at = CASE WHEN whatsapp_opt_in THEN now() ELSE NULL END WHERE id=$1', [id]);
      await audit(c, ctx, 'UPDATE', 'customers', id, old, rows[0]);
      return rows[0];
    });
  }

  /** Area move keeps history; existing invoices keep their own area snapshot. */
  @Perm('customers.manage') @Post(':id/move')
  move(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(z.object({ areaId: uuid }))) b: { areaId: string }) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const old = (await c.query('SELECT id, area_id FROM customers WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!old) throw new NotFoundException();
      if (old.area_id === b.areaId) throw new BadRequestException('Customer is already in that area');
      await c.query('UPDATE customers SET area_id=$2, updated_at=now() WHERE id=$1', [id, b.areaId]);
      await c.query('INSERT INTO customer_area_history (business_id,customer_id,from_area,to_area,moved_by) VALUES ($1,$2,$3,$4,$5)', [ctx.businessId, id, old.area_id, b.areaId, ctx.userId]);
      await audit(c, ctx, 'AREA_MOVE', 'customers', id, { area_id: old.area_id }, { area_id: b.areaId });
      return { id, areaId: b.areaId };
    });
  }

  @Get(':id/ledger') ledger(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT entry_date::text, narration, debit, credit, SUM(debit-credit) OVER (ORDER BY id) AS balance FROM party_ledger WHERE party_type='CUSTOMER' AND party_id=$1 ORDER BY id`, [id])).rows);
  }
}
