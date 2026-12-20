import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Req } from '@nestjs/common';
import * as argon2 from 'argon2';
import { randomInt } from 'crypto';
import { PoolClient } from 'pg';
import { Db, Ctx } from '../db/db.service';
import { Perm } from '../auth/guards';
import { hashPassword } from '../auth/password';
import { ZodPipe, z, text } from '../common/zod';
import { audit } from '../common/audit';

const phone = z.string().regex(/^[0-9+]{8,15}$/, 'phone must be 8-15 digits');
const role = z.enum(['ADMIN', 'MANAGER', 'DRIVER']);
const createSchema = z.object({ name: text(120), phone, role }).strict();
const patchSchema = z.object({ name: text(120), phone, role, isActive: z.boolean() }).partial().strict();
const permsSchema = z.object({ codes: z.array(z.string().max(60)).max(50) }).strict();
const pwSchema = z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(10).max(200) }).strict();

const COLS = 'id, name, phone, role, is_active, locked_until, failed_logins, created_at';   // never password_hash
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
/** 12-char one-time password from a CSPRNG (no look-alike characters). Shown once, never stored in clear. */
const tempPassword = () => Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('') + '#7';

@Controller('users')
export class UsersController {
  constructor(private db: Db) {}

  /** Admin: anyone. Manager with users.manage: drivers only, and cannot hand out permissions. */
  private guardTarget(ctx: Ctx, target: { role: string }) {
    if (ctx.role !== 'ADMIN' && target.role !== 'DRIVER') throw new ForbiddenException('Only an admin can manage admins and managers');
  }
  private async load(c: PoolClient, id: string) {
    const u = (await c.query(`SELECT ${COLS}, token_version FROM users WHERE id=$1 FOR UPDATE`, [id])).rows[0];
    if (!u) throw new NotFoundException();
    return u;
  }
  private async lastAdminCheck(c: PoolClient, ctx: Ctx, id: string) {
    const n = (await c.query(`SELECT count(*)::int n FROM users WHERE role='ADMIN' AND is_active AND id<>$1`, [id])).rows[0].n;
    if (n === 0) throw new BadRequestException('There must always be at least one active admin');
  }

  @Perm('users.manage') @Get()
  list(@Req() req: any) {
    return this.db.tx(req.ctx, async c => (await c.query(
      `SELECT ${COLS}, COALESCE((SELECT array_agg(permission_code ORDER BY permission_code) FROM user_permissions p WHERE p.user_id=users.id), '{}') AS permissions
       FROM users ORDER BY is_active DESC, role, name`)).rows);
  }

  @Perm('users.manage') @Get('permissions')
  catalogue(@Req() req: any) { return this.db.tx(req.ctx, async c => (await c.query('SELECT code, description FROM permissions ORDER BY code')).rows); }

  @Perm('users.manage') @Post()
  create(@Req() req: any, @Body(new ZodPipe(createSchema)) b: z.infer<typeof createSchema>) {
    const ctx: Ctx = req.ctx; this.guardTarget(ctx, { role: b.role });
    const pw = tempPassword();
    return this.db.tx(ctx, async c => {
      const { rows } = await c.query(`INSERT INTO users (business_id,name,phone,password_hash,role) VALUES ($1,$2,$3,$4,$5) RETURNING ${COLS}`,
        [ctx.businessId, b.name, b.phone, await hashPassword(pw), b.role]);
      await audit(c, ctx, 'CREATE', 'users', rows[0].id, null, rows[0]);
      return { user: rows[0], temporaryPassword: pw };           // returned once; only the hash is stored
    });
  }

  @Perm('users.manage') @Patch(':id')
  update(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(patchSchema)) b: z.infer<typeof patchSchema>) {
    const ctx: Ctx = req.ctx;
    if (!Object.keys(b).length) throw new BadRequestException('Nothing to update');
    return this.db.tx(ctx, async c => {
      const old = await this.load(c, id);
      this.guardTarget(ctx, old); if (b.role) this.guardTarget(ctx, { role: b.role });
      if (id === ctx.userId && (b.isActive === false || (b.role && b.role !== old.role))) throw new BadRequestException('You cannot deactivate or change the role of your own account');
      if (old.role === 'ADMIN' && (b.isActive === false || (b.role && b.role !== 'ADMIN'))) await this.lastAdminCheck(c, ctx, id);
      const sessionImpact = (b.isActive !== undefined && b.isActive !== old.is_active) || (b.role && b.role !== old.role);
      const { rows } = await c.query(
        `UPDATE users SET name=COALESCE($2,name), phone=COALESCE($3,phone), role=COALESCE($4::user_role,role), is_active=COALESCE($5,is_active),
           token_version = token_version + $6, updated_at=now() WHERE id=$1 RETURNING ${COLS}`,
        [id, b.name ?? null, b.phone ?? null, b.role ?? null, b.isActive ?? null, sessionImpact ? 1 : 0]);
      if (sessionImpact) await c.query('UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [id]);
      // Only managers carry grants; drop them if the user stops being one.
      if (b.role && b.role !== 'MANAGER') await c.query('DELETE FROM user_permissions WHERE user_id=$1', [id]);
      await audit(c, ctx, 'UPDATE', 'users', id, old, rows[0]);
      return rows[0];
    });
  }

  /** Replace a manager's permission set. Admin only (granting power is itself a privileged act). */
  @Perm('users.manage') @Put(':id/permissions')
  setPermissions(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(permsSchema)) b: z.infer<typeof permsSchema>) {
    const ctx: Ctx = req.ctx;
    if (ctx.role !== 'ADMIN') throw new ForbiddenException('Only an admin can change permissions');
    const codes = [...new Set(b.codes)];
    return this.db.tx(ctx, async c => {
      const u = await this.load(c, id);
      if (u.role !== 'MANAGER') throw new BadRequestException('Permissions apply to managers only (admins have all, drivers none)');
      const known = (await c.query('SELECT code FROM permissions WHERE code = ANY($1)', [codes])).rows.map((r: any) => r.code);
      const bad = codes.filter(x => !known.includes(x));
      if (bad.length) throw new BadRequestException(`Unknown permission: ${bad.join(', ')}`);
      const before = (await c.query('SELECT permission_code FROM user_permissions WHERE user_id=$1 ORDER BY 1', [id])).rows.map((r: any) => r.permission_code);
      await c.query('DELETE FROM user_permissions WHERE user_id=$1', [id]);
      if (codes.length) await c.query('INSERT INTO user_permissions (user_id, permission_code) SELECT $1, unnest($2::text[])', [id, codes]);
      await audit(c, ctx, 'UPDATE', 'user_permissions', id, { permissions: before }, { permissions: [...codes].sort() });
      return { id, permissions: [...codes].sort() };
    });
  }

  @Perm('users.manage') @Post(':id/reset-password')
  resetPassword(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    const ctx: Ctx = req.ctx; const pw = tempPassword();
    return this.db.tx(ctx, async c => {
      const u = await this.load(c, id); this.guardTarget(ctx, u);
      await c.query('UPDATE users SET password_hash=$2, failed_logins=0, locked_until=NULL, token_version=token_version+1, updated_at=now() WHERE id=$1', [id, await hashPassword(pw)]);
      await c.query('UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [id]);
      await audit(c, ctx, 'RESET_PASSWORD', 'users', id, null, { userId: id });
      return { temporaryPassword: pw };
    });
  }

  @Perm('users.manage') @Post(':id/revoke-sessions')
  revoke(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const u = await this.load(c, id); this.guardTarget(ctx, u);
      await c.query('UPDATE users SET token_version=token_version+1 WHERE id=$1', [id]);
      await c.query('UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [id]);
      await audit(c, ctx, 'REVOKE_SESSIONS', 'users', id, null, null);
      return { ok: true };
    });
  }

  /** Any signed-in user changes their own password; all their sessions (including this one) are then revoked. */
  @Post('me/password')
  async changeOwn(@Req() req: any, @Body(new ZodPipe(pwSchema)) b: z.infer<typeof pwSchema>) {
    const ctx: Ctx = req.ctx;
    return this.db.tx(ctx, async c => {
      const cur = (await c.query('SELECT password_hash FROM users WHERE id=$1 FOR UPDATE', [ctx.userId])).rows[0];
      if (!cur || !(await argon2.verify(cur.password_hash, b.currentPassword))) throw new BadRequestException('Current password is incorrect');
      if (b.newPassword === b.currentPassword) throw new BadRequestException('Choose a different password');
      await c.query('UPDATE users SET password_hash=$2, token_version=token_version+1, updated_at=now() WHERE id=$1', [ctx.userId, await hashPassword(b.newPassword)]);
      await c.query('UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [ctx.userId]);
      await audit(c, ctx, 'CHANGE_PASSWORD', 'users', ctx.userId, null, null);
      return { ok: true };
    });
  }
}
