import { BadRequestException, Controller, Get, Post, Query, Req } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Db, Ctx } from '../db/db.service';
import { Perm, Roles } from '../auth/guards';
import { audit } from '../common/audit';
import { StockService } from './stock.service';

const SELLABLE = ['WAREHOUSE', 'FACTORY', 'DEPOT', 'VEHICLE'];

@Roles('ADMIN', 'MANAGER')
@Controller('stock/expiry')
export class ExpiryController {
  constructor(private db: Db, private stock: StockService) {}

  /** Batches that have expired or will within `days`, still sitting in sellable locations. */
  @Get() report(@Req() req: any, @Query('days') days = '3') {
    const n = Number(days); if (!Number.isInteger(n) || n < 0 || n > 365) throw new BadRequestException('days must be 0-365');
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT i.name AS item, i.base_unit, bt.batch_no, bt.expiry_date::text, (bt.expiry_date - biz_today()) AS days_left, l.name AS location, l.type AS location_type, b.qty::text,
              CASE WHEN bt.expiry_date < biz_today() THEN 'EXPIRED' ELSE 'NEAR_EXPIRY' END AS status
       FROM stock_balances b JOIN batches bt ON bt.id=b.batch_id JOIN items i ON i.id=b.item_id JOIN locations l ON l.id=b.location_id
       WHERE b.qty > 0 AND l.type = ANY($1::location_type[]) AND bt.expiry_date IS NOT NULL AND bt.expiry_date <= biz_today() + $2::int
       ORDER BY bt.expiry_date, i.name`, [SELLABLE, n])).rows);
  }

  /** Move everything past its expiry out of sellable stock into the Expired location (ledger entries, never edits). */
  @Perm('stock.adjust') @Post('sweep')
  sweep(@Req() req: any) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const dest = await this.stock.locationByType(c, 'EXPIRED');
      const rows = (await c.query(
        `SELECT b.item_id, b.batch_id, b.location_id, b.qty::text, bt.unit_cost::text, i.name AS item, l.name AS location, bt.batch_no
         FROM stock_balances b JOIN batches bt ON bt.id=b.batch_id JOIN items i ON i.id=b.item_id JOIN locations l ON l.id=b.location_id
         WHERE b.qty > 0 AND l.type = ANY($1::location_type[]) AND bt.expiry_date < biz_today() ORDER BY b.id FOR UPDATE OF b`, [SELLABLE])).rows;
      const sweepId = randomUUID(); const moved: any[] = [];
      for (const r of rows) {
        const base = { itemId: r.item_id, batchId: r.batch_id, unitCost: r.unit_cost, reason: 'EXPIRY', refType: 'EXPIRY_SWEEP', refId: sweepId, refLineId: randomUUID(), tripId: null };
        await this.stock.post(c, ctx, { ...base, locationId: r.location_id, qty: `-${r.qty}` });
        await this.stock.post(c, ctx, { ...base, locationId: dest.id, qty: r.qty });
        moved.push({ item: r.item, batchNo: r.batch_no, location: r.location, qty: r.qty });
      }
      if (moved.length) await audit(c, ctx, 'EXPIRY_SWEEP', 'stock_movements', sweepId, null, { moved });
      return { moved, count: moved.length };
    });
  }
}
