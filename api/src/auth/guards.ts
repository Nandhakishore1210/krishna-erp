import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as jwt from 'jsonwebtoken';
import { Db, Ctx } from '../db/db.service';
import { cfg } from '../config';

export const Public = () => SetMetadata('public', true);
export const Roles = (...r: Ctx['role'][]) => SetMetadata('roles', r);
/** Admin always passes; Manager needs the permission granted by an Admin; Driver never. */
export const Perm = (...p: string[]) => SetMetadata('perms', p);
export const hasPerm = (ctx: Ctx, p: string) => ctx.role === 'ADMIN' || (ctx.role === 'MANAGER' && ctx.permissions.includes(p));

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private db: Db, private reflector: Reflector) {}
  async canActivate(cx: ExecutionContext) {
    const h = [cx.getHandler(), cx.getClass()];
    if (this.reflector.getAllAndOverride('public', h)) return true;
    const req = cx.switchToHttp().getRequest();
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    if (!m) throw new UnauthorizedException();
    let p: any;
    try { p = jwt.verify(m[1], cfg.JWT_ACCESS_SECRET, { algorithms: ['HS256'] }); } catch { throw new UnauthorizedException(); }
    // Re-check the user on every request so deactivation / role change / token_version bump take effect at once.
    const { rows, perms } = await this.db.tx(null, async c => {
      const r = (await c.query('SELECT * FROM auth_user_by_id($1)', [p.sub])).rows;
      let pr: any[] = [];
      if (r[0]) {
        await c.query(`SELECT set_config('app.business_id',$1,true)`, [r[0].business_id]);
        pr = (await c.query('SELECT permission_code FROM user_permissions WHERE user_id=$1', [p.sub])).rows;
      }
      return { rows: r, perms: pr };
    });
    const u = rows[0];
    if (!u || !u.is_active || u.token_version !== p.tv) throw new UnauthorizedException();
    // Absence cover: lend the absent manager's permissions for the marked dates only. Never lent: users.manage; never chained
    // (only the lender's own grants count, not what the lender is himself covering). Lender must still be an active manager.
    let cover: { userId: string; name: string; endDate: string }[] = [];
    let lent: string[] = [];
    if (u.role === 'MANAGER') {
      const d = await this.db.tx({ userId: u.id, businessId: u.business_id, role: u.role, permissions: [] }, async c => ({
        w: (await c.query(`SELECT d.from_user_id, f.name, d.end_date::text AS end_date FROM permission_delegations d JOIN users f ON f.id=d.from_user_id
                WHERE d.to_user_id=$1 AND d.revoked_at IS NULL AND f.is_active AND f.role='MANAGER' AND biz_today() BETWEEN d.start_date AND d.end_date`, [u.id])).rows,
        p: (await c.query(`SELECT DISTINCT up.permission_code FROM permission_delegations d JOIN user_permissions up ON up.user_id=d.from_user_id
                JOIN users f ON f.id=d.from_user_id
                WHERE d.to_user_id=$1 AND d.revoked_at IS NULL AND f.is_active AND f.role='MANAGER' AND biz_today() BETWEEN d.start_date AND d.end_date
                  AND up.permission_code <> 'users.manage'`, [u.id])).rows,
      }));
      cover = d.w.map((x: any) => ({ userId: x.from_user_id, name: x.name, endDate: x.end_date })); lent = d.p.map((x: any) => x.permission_code);
    }
    const ctx: Ctx = { userId: u.id, businessId: u.business_id, role: u.role, permissions: [...new Set([...perms.map((x: any) => x.permission_code), ...lent])], cover,
      ip: req.ip, device: String(req.headers['user-agent'] ?? '').slice(0, 200) };
    req.ctx = ctx;

    const roles: string[] | undefined = this.reflector.getAllAndOverride('roles', h);
    if (roles && !roles.includes(ctx.role)) throw new ForbiddenException();
    const need: string[] | undefined = this.reflector.getAllAndOverride('perms', h);
    if (need && !need.every(x => hasPerm(ctx, x))) throw new ForbiddenException();
    return true;
  }
}
