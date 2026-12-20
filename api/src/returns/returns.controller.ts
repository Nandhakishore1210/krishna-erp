import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { Db, Ctx } from '../db/db.service';
import { Perm, Roles } from '../auth/guards';
import { ZodPipe, z, uuid, text, posQty, nonNegMoney } from '../common/zod';
import { ReturnsService } from './returns.service';

export const returnSchema = z.object({
  clientTxnId: uuid, customerId: uuid, tripId: uuid.optional(), returnType: z.enum(['DAMAGED', 'EXPIRED', 'UNSOLD', 'OTHER']), reason: z.string().max(200).optional(),
  lines: z.array(z.union([z.object({ invoiceLineId: uuid, qty: posQty }).strict(), z.object({ itemId: uuid, batchId: uuid.optional(), qtyBase: posQty }).strict()])).min(1).max(60),
}).strict();
const inspectSchema = z.object({
  warehouseId: uuid.optional(),
  lines: z.array(z.object({ lineId: uuid, condition: z.enum(['SALEABLE', 'DAMAGED', 'EXPIRED']), credit: nonNegMoney.optional() }).strict()).min(1).max(60),
}).strict();

@Roles('ADMIN', 'MANAGER')
@Perm('returns.inspect')
@Controller('returns')
export class ReturnsController {
  constructor(private db: Db, private svc: ReturnsService) {}

  @Get() list(@Req() req: any, @Query('status') status?: string) {
    if (status && !['PENDING_INSPECTION', 'INSPECTED', 'CANCELLED'].includes(status)) throw new BadRequestException('Invalid status');
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT r.id, r.return_no, r.status, r.return_type, r.reason, r.created_at, r.credit_amount::text, cu.name AS customer, a.name AS area, u.name AS recorded_by, inv.invoice_no,
         (SELECT COALESCE(SUM(proposed_credit),0)::text FROM return_lines WHERE return_id=r.id) AS proposed_credit,
         (SELECT count(*)::int FROM return_lines WHERE return_id=r.id) AS line_count
       FROM returns r JOIN customers cu ON cu.id=r.customer_id JOIN areas a ON a.id=cu.area_id LEFT JOIN users u ON u.id=r.created_by LEFT JOIN invoices inv ON inv.id=r.invoice_id
       WHERE ($1::text IS NULL OR r.status=$1) ORDER BY r.created_at DESC LIMIT 200`, [status ?? null])).rows);
  }

  @Get(':id') one(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(req.ctx, async c => {
      const r = (await c.query(`SELECT r.*, cu.name AS customer, inv.invoice_no FROM returns r JOIN customers cu ON cu.id=r.customer_id LEFT JOIN invoices inv ON inv.id=r.invoice_id WHERE r.id=$1`, [id])).rows[0];
      if (!r) throw new NotFoundException();
      r.lines = (await c.query(
        `SELECT l.id, it.name AS item, it.base_unit, p.name AS pack, bt.batch_no, bt.expiry_date::text, l.qty_entered::text, l.qty_base::text, l.proposed_credit::text, l.condition, l.credit::text
         FROM return_lines l JOIN items it ON it.id=l.item_id LEFT JOIN item_packs p ON p.id=l.pack_id LEFT JOIN batches bt ON bt.id=l.batch_id WHERE l.return_id=$1 ORDER BY it.name`, [id])).rows;
      return r;
    });
  }

  @Post() create(@Req() req: any, @Body(new ZodPipe(returnSchema)) b: z.infer<typeof returnSchema>) {
    const ctx: Ctx = req.ctx; return this.db.tx(ctx, c => this.svc.create(c, ctx, b));
  }
  @Post(':id/inspect') inspect(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(inspectSchema)) b: z.infer<typeof inspectSchema>) {
    const ctx: Ctx = req.ctx; return this.db.tx(ctx, c => this.svc.inspect(c, ctx, id, b));
  }
  @Post(':id/cancel') cancel(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(z.object({ reason: text(200) }).strict())) b: { reason: string }) {
    const ctx: Ctx = req.ctx; return this.db.tx(ctx, c => this.svc.cancel(c, ctx, id, b.reason));
  }
}
