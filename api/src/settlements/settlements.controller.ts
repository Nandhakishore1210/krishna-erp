import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Db, Ctx } from '../db/db.service';
import { Perm, Roles } from '../auth/guards';
import { ZodPipe, z, uuid, text, isoDate, nonNegMoney } from '../common/zod';
import { audit } from '../common/audit';

/** Cash/UPI a driver collected on a date, straight from posted receipts (credit notes and cancelled receipts excluded). */
export async function expectedFor(c: PoolClient, driverId: string, date: string) {
  const t = (await c.query(
    `SELECT COALESCE(SUM(amount) FILTER (WHERE mode='CASH'),0)::numeric(14,2)::text AS cash, COALESCE(SUM(amount) FILTER (WHERE mode='UPI'),0)::numeric(14,2)::text AS upi,
            COALESCE(SUM(amount) FILTER (WHERE mode='BANK'),0)::numeric(14,2)::text AS bank, count(*)::int AS receipts
     FROM customer_payments WHERE collected_by=$1 AND status='POSTED' AND mode IN ('CASH','UPI','BANK') AND (paid_at AT TIME ZONE 'Asia/Kolkata')::date=$2::date`, [driverId, date])).rows[0];
  return t as { cash: string; upi: string; bank: string; receipts: number };
}

const createSchema = z.object({ driverId: uuid, settleDate: isoDate, cashHanded: nonNegMoney, notes: z.string().max(300).optional() }).strict();

@Controller('settlements')
export class SettlementsController {
  constructor(private db: Db) {}

  @Roles('ADMIN', 'MANAGER') @Perm('cash.settle') @Get('expected')
  expected(@Req() req: any, @Query('driverId', ParseUUIDPipe) driverId: string, @Query('date') date: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) throw new BadRequestException('date must be YYYY-MM-DD');
    return this.db.tx(req.ctx, async c => {
      const drv = (await c.query(`SELECT id, name FROM users WHERE id=$1 AND role='DRIVER'`, [driverId])).rows[0];
      if (!drv) throw new NotFoundException('Driver not found');
      const exp = await expectedFor(c, driverId, date);
      const receipts = (await c.query(
        `SELECT p.receipt_no, p.amount::text, p.mode, p.paid_at, cu.name AS customer FROM customer_payments p JOIN customers cu ON cu.id=p.customer_id
         WHERE p.collected_by=$1 AND p.status='POSTED' AND p.mode IN ('CASH','UPI','BANK') AND (p.paid_at AT TIME ZONE 'Asia/Kolkata')::date=$2::date ORDER BY p.paid_at`, [driverId, date])).rows;
      const existing = (await c.query(`SELECT id, cash_handed::text, difference::text FROM driver_cash_settlements WHERE driver_id=$1 AND settle_date=$2 AND voided_at IS NULL`, [driverId, date])).rows[0] ?? null;
      const driverCount = (await c.query(`SELECT counted_total::text, difference::text, denominations, notes, created_at FROM driver_cash_counts WHERE driver_id=$1 AND count_date=$2 AND voided_at IS NULL`, [driverId, date])).rows[0] ?? null;
      return { driver: drv.name, date, expected: exp, receipts, settlement: existing, driverCount };
    });
  }

  @Roles('ADMIN', 'MANAGER') @Perm('cash.settle') @Post()
  create(@Req() req: any, @Body(new ZodPipe(createSchema)) b: z.infer<typeof createSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const today = (await c.query('SELECT biz_today()::text d')).rows[0].d;
      if (b.settleDate > today) throw new BadRequestException('Cannot settle a future date');
      if (!(await c.query(`SELECT 1 FROM users WHERE id=$1 AND role='DRIVER'`, [b.driverId])).rowCount) throw new NotFoundException('Driver not found');
      const exp = await expectedFor(c, b.driverId, b.settleDate);       // computed here, never taken from the client
      const diff = (await c.query('SELECT ($1::numeric - $2::numeric)::text d', [b.cashHanded, exp.cash])).rows[0].d as string;
      if (Number(diff) !== 0 && !b.notes?.trim()) throw new BadRequestException('Add a note explaining the shortage or excess');
      let row;
      try {
        row = (await c.query(
          `INSERT INTO driver_cash_settlements (business_id,driver_id,settle_date,expected_cash,expected_upi,cash_handed,difference,received_by,notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
          [ctx.businessId, b.driverId, b.settleDate, exp.cash, exp.upi, b.cashHanded, diff, ctx.userId, b.notes ?? null])).rows[0];
      } catch (e: any) { if (e.code === '23505') throw new ConflictException('That day is already settled for this driver. Void it first to redo it.'); throw e; }
      await audit(c, ctx, 'SETTLE', 'driver_cash_settlements', row.id, null, { driver: b.driverId, date: b.settleDate, expected: exp.cash, handed: b.cashHanded, difference: diff });
      return { id: row.id, expectedCash: exp.cash, expectedUpi: exp.upi, cashHanded: b.cashHanded, difference: diff };
    });
  }

  @Roles('ADMIN', 'MANAGER') @Perm('cash.settle') @Get()
  list(@Req() req: any, @Query('driverId') driverId?: string, @Query('from') from?: string, @Query('to') to?: string) {
    if (driverId && !/^[0-9a-f-]{36}$/i.test(driverId)) throw new BadRequestException('Invalid driverId');
    for (const d of [from, to]) if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new BadRequestException('Dates must be YYYY-MM-DD');
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT s.id, s.settle_date::text, u.name AS driver, s.driver_id, s.expected_cash::text, s.expected_upi::text, s.cash_handed::text, s.difference::text, s.notes, r.name AS received_by, s.voided_at, s.void_reason
       FROM driver_cash_settlements s JOIN users u ON u.id=s.driver_id JOIN users r ON r.id=s.received_by
       WHERE ($1::uuid IS NULL OR s.driver_id=$1) AND ($2::date IS NULL OR s.settle_date>=$2) AND ($3::date IS NULL OR s.settle_date<=$3) ORDER BY s.settle_date DESC, s.created_at DESC LIMIT 300`,
      [driverId ?? null, from ?? null, to ?? null])).rows);
  }

  /** Running shortage per driver (sum of live differences; negative = driver owes the business). */
  @Roles('ADMIN', 'MANAGER') @Perm('cash.settle') @Get('balances')
  balances(@Req() req: any) {
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT u.id AS driver_id, u.name AS driver, COALESCE(SUM(s.difference),0)::text AS net_difference, count(s.id)::int AS settlements
       FROM users u LEFT JOIN driver_cash_settlements s ON s.driver_id=u.id AND s.voided_at IS NULL WHERE u.role='DRIVER' AND u.is_active GROUP BY u.id, u.name ORDER BY u.name`)).rows);
  }

  @Roles('ADMIN') @Post(':id/void')
  void(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(z.object({ reason: text(200) }).strict())) b: { reason: string }) {
    const ctx: Ctx = req.ctx; if (ctx.role !== 'ADMIN') throw new ForbiddenException();
    return this.db.tx(ctx, async c => {
      const r = (await c.query(`UPDATE driver_cash_settlements SET voided_at=now(), voided_by=$2, void_reason=$3 WHERE id=$1 AND voided_at IS NULL RETURNING id`, [id, ctx.userId, b.reason])).rows[0];
      if (!r) throw new BadRequestException('Settlement not found or already voided');
      await audit(c, ctx, 'VOID', 'driver_cash_settlements', id, null, { reason: b.reason });
      return { id, voided: true };
    });
  }
}
