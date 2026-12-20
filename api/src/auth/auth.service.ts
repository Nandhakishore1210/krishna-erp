import { Injectable, UnauthorizedException } from '@nestjs/common';
import * as argon2 from 'argon2';
import * as jwt from 'jsonwebtoken';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { Db } from '../db/db.service';
import { cfg } from '../config';

const MAX_FAILS = 5, LOCK_MIN = 15;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
// Pre-computed hash so unknown-user logins cost the same as wrong-password logins (no user enumeration by timing).
let dummyHash: Promise<string> | undefined;
const getDummy = () => (dummyHash ??= argon2.hash('not-a-real-password', { type: argon2.argon2id }));

export interface Tokens { accessToken: string; refreshToken: string; expiresIn: number }
export { hashPassword } from './password';

@Injectable()
export class AuthService {
  constructor(private db: Db) {}

  private sign(u: { id: string; business_id: string; role: string; token_version: number }) {
    return jwt.sign({ sub: u.id, bid: u.business_id, role: u.role, tv: u.token_version }, cfg.JWT_ACCESS_SECRET,
      { algorithm: 'HS256', expiresIn: cfg.ACCESS_TTL_MIN * 60 });
  }
  private async issueRefresh(c: any, userId: string, family: string, meta: { ip?: string; ua?: string }) {
    const raw = randomBytes(48).toString('base64url');
    await c.query(`INSERT INTO refresh_tokens (user_id,family_id,token_hash,expires_at,ip,user_agent) VALUES ($1,$2,$3, now()+make_interval(days=>$4),$5,$6)`,
      [userId, family, sha(raw), cfg.REFRESH_TTL_DAYS, meta.ip ?? null, (meta.ua ?? '').slice(0, 300)]);
    return raw;
  }

  async login(phone: string, password: string, businessId: string | undefined, meta: { ip?: string; ua?: string }): Promise<Tokens & { user: any }> {
    const r = await this.db.tx(null, async c => {
      const { rows } = await c.query('SELECT * FROM auth_find_user($1,$2)', [phone, businessId ?? null]);
      const u = rows.length === 1 ? rows[0] : null;     // ambiguous phone across businesses => must pass businessId
      const locked = u?.locked_until && new Date(u.locked_until) > new Date();
      const ok = await argon2.verify(u && !locked ? u.password_hash : await getDummy(), password).catch(() => false);
      if (!u || locked || !u.is_active || !ok) {
        if (u && !locked) await c.query('SELECT auth_record_login($1,false,$2,$3)', [u.id, MAX_FAILS, LOCK_MIN]);
        return { fail: true as const };   // returned, not thrown: throwing would roll back the failure counter
      }
      await c.query('SELECT auth_record_login($1,true,$2,$3)', [u.id, MAX_FAILS, LOCK_MIN]);
      const refreshToken = await this.issueRefresh(c, u.id, randomUUID(), meta);
      return { fail: false as const, accessToken: this.sign(u), refreshToken, expiresIn: cfg.ACCESS_TTL_MIN * 60, user: { id: u.id, name: u.name, role: u.role, businessId: u.business_id } };
    });
    if (r.fail) throw new UnauthorizedException('Invalid phone or password');   // same message for every failure
    const { fail, ...out } = r;
    return out;
  }

  /** Rotation: each refresh token works once. Replaying a used token revokes the whole family (theft signal). */
  async refresh(raw: string, meta: { ip?: string; ua?: string }): Promise<Tokens> {
    // The replay-detection revoke must persist, so it is committed separately from the failing request.
    const result = await this.db.tx(null, async c => {
      const { rows } = await c.query('SELECT * FROM refresh_tokens WHERE token_hash=$1 FOR UPDATE', [sha(raw)]);
      const t = rows[0];
      if (!t || t.revoked_at || new Date(t.expires_at) < new Date()) return { error: true };
      if (t.used_at) {
        await c.query('UPDATE refresh_tokens SET revoked_at=now() WHERE family_id=$1 AND revoked_at IS NULL', [t.family_id]);
        return { error: true };
      }
      const { rows: ur } = await c.query('SELECT * FROM auth_user_by_id($1)', [t.user_id]);
      const u = ur[0];
      if (!u || !u.is_active) return { error: true };
      await c.query('UPDATE refresh_tokens SET used_at=now() WHERE id=$1', [t.id]);
      const refreshToken = await this.issueRefresh(c, u.id, t.family_id, meta);
      return { tokens: { accessToken: this.sign(u), refreshToken, expiresIn: cfg.ACCESS_TTL_MIN * 60 } };
    });
    if ('error' in result) throw new UnauthorizedException('Session expired');
    return result.tokens!;
  }

  async logout(raw: string | undefined) {
    if (!raw) return;
    await this.db.tx(null, async c => {
      await c.query('UPDATE refresh_tokens SET revoked_at=now() WHERE family_id=(SELECT family_id FROM refresh_tokens WHERE token_hash=$1) AND revoked_at IS NULL', [sha(raw)]);
    });
  }
}
