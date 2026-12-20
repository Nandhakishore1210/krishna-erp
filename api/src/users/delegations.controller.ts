import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { Db, Ctx } from '../db/db.service';
import { Roles } from '../auth/guards';
import { ZodPipe, z, uuid, isoDate } from '../common/zod';
import { audit } from '../common/audit';

const createSchema = z.object({ fromUserId: uuid.optional(), toUserId: uuid, startDate: isoDate, endDate: isoDate, note: z.string().max(200).optional() }).strict();

/** Absence cover. The absent manager (or an admin) lends his permissions to another manager for marked dates only. */
@Roles('ADMIN', 'MANAGER')
@Controller('delegations')
export class DelegationsController {
  constructor(private db: Db) {}

  @Get() list(@Req() req: any) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => (await c.query(
      `SELECT d.id, d.from_user_id, f.name AS from_name, d.to_user_id, t.name AS to_name, d.start_date, d.end_date, d.note, d.created_at, d.revoked_at,
              CASE WHEN d.revoked_at IS NOT NULL THEN 'REVOKED' WHEN biz_today() < d.start_date THEN 'UPCOMING' WHEN biz_today() > d.end_date THEN 'ENDED' ELSE 'ACTIVE' END AS status
       FROM permission_delegations d JOIN users f ON f.id=d.from_user_id JOIN users t ON t.id=d.to_user_id
       WHERE $1 OR d.from_user_id=$2 OR d.to_user_id=$2 ORDER BY d.start_date DESC, d.created_at DESC LIMIT 200`, [ctx.role === 'ADMIN', ctx.userId])).rows);
  }

  @Get('managers') managers(@Req() req: any) {
    return this.db.tx(req.ctx, async c => (await c.query(`SELECT id, name FROM users WHERE role='MANAGER' AND is_active ORDER BY name`)).rows);
  }

  @Post() create(@Req() req: any, @Body(new ZodPipe(createSchema)) b: z.infer<typeof createSchema>) {
    const ctx: Ctx = req.ctx;
    const from = b.fromUserId ?? ctx.userId;
    if (ctx.role !== 'ADMIN' && from !== ctx.userId) throw new ForbiddenException('You can only mark your own absence');
    if (b.endDate < b.startDate) throw new BadRequestException('End date is before start date');
    return this.db.tx(ctx, async c => {
      const today = (await c.query('SELECT biz_today()::text d')).rows[0].d;
      if (ctx.role !== 'ADMIN' && b.startDate < today) throw new BadRequestException('Cover cannot start in the past');
      const us = (await c.query(`SELECT id, name, role, is_active FROM users WHERE id = ANY($1)`, [[from, b.toUserId]])).rows;
      const f = us.find((u: any) => u.id === from), t = us.find((u: any) => u.id === b.toUserId);
      if (!f || !t) throw new NotFoundException('User not found');
      if (f.role !== 'MANAGER' || t.role !== 'MANAGER') throw new BadRequestException('Cover is between managers only');
      if (!f.is_active || !t.is_active) throw new BadRequestException('Both users must be active');
      if (from === b.toUserId) throw new BadRequestException('Choose a different covering manager');
      let r;
      try {
        r = (await c.query(`INSERT INTO permission_delegations (business_id,from_user_id,to_user_id,start_date,end_date,note,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
          [ctx.businessId, from, b.toUserId, b.startDate, b.endDate, b.note ?? null, ctx.userId])).rows[0];
      } catch (e: any) { if (e.code === '23514') throw new BadRequestException('Cover can last at most 31 days'); throw e; }
      await audit(c, ctx, 'CREATE', 'permission_delegations', r.id, null, { ...r, from_name: f.name, to_name: t.name });
      return r;
    });
  }

  @Post(':id/revoke') revoke(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const d = (await c.query('SELECT * FROM permission_delegations WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!d) throw new NotFoundException();
      if (ctx.role !== 'ADMIN' && d.from_user_id !== ctx.userId) throw new ForbiddenException('Only the absent manager or an admin can end cover');
      if (d.revoked_at) return d;
      const r = (await c.query('UPDATE permission_delegations SET revoked_at=now(), revoked_by=$2 WHERE id=$1 RETURNING *', [id, ctx.userId])).rows[0];
      await audit(c, ctx, 'REVOKE', 'permission_delegations', id, d, r);
      return r;
    });
  }

  /** What the covering manager did on the absent manager's behalf: the "noted by" trail. */
  @Get(':id/activity') activity(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const d = (await c.query(`SELECT d.*, t.name AS to_name, f.name AS from_name FROM permission_delegations d JOIN users t ON t.id=d.to_user_id JOIN users f ON f.id=d.from_user_id WHERE d.id=$1`, [id])).rows[0];
      if (!d) throw new NotFoundException();
      if (ctx.role !== 'ADMIN' && ![d.from_user_id, d.to_user_id].includes(ctx.userId)) throw new ForbiddenException();
      const rows = (await c.query(
        `SELECT a.at, a.action, a.table_name, a.record_id, a.new_data FROM audit_logs a
         WHERE a.user_id=$1 AND $2::uuid = ANY(a.acting_for) AND (a.at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $3 AND $4 ORDER BY a.at DESC LIMIT 500`,
        [d.to_user_id, d.from_user_id, d.start_date, d.end_date])).rows;
      return { delegation: d, notedBy: d.to_name, onBehalfOf: d.from_name, actions: rows };
    });
  }
}
