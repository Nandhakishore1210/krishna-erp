import { Body, Controller, Get, NotFoundException, Patch, Req } from '@nestjs/common';
import { Db, Ctx } from '../db/db.service';
import { Roles } from '../auth/guards';
import { ZodPipe, z } from '../common/zod';
import { audit } from '../common/audit';

const opt = (n: number) => z.string().trim().max(n).transform(v => v || null).nullable();
const patch = z.object({
  name: z.string().trim().min(1).max(120), phone: opt(30), email: z.string().trim().max(120).email().or(z.literal('')).transform(v => v || null).nullable(), address: opt(300),
  gstin: z.string().trim().toUpperCase().regex(/^[0-9A-Z]{15}$/, 'GSTIN has 15 letters/digits').or(z.literal('')).transform(v => v || null).nullable(), tagline: opt(120), productLine: opt(300),
}).partial().strict();
const COLS = 'id, name, phone, email, address, gstin, tagline, product_line';

/** The business details printed on every bill. Everyone signed in can read them (bills need them); only the admin changes them. */
@Controller('business')
export class BusinessController {
  constructor(private db: Db) {}
  @Get() get(@Req() req: any) {
    return this.db.tx(req.ctx, async c => { const r = (await c.query(`SELECT ${COLS} FROM businesses WHERE id=$1`, [req.ctx.businessId])).rows[0]; if (!r) throw new NotFoundException(); return r; });
  }
  @Roles('ADMIN') @Patch() update(@Req() req: any, @Body(new ZodPipe(patch)) b: z.infer<typeof patch>) {
    const ctx: Ctx = req.ctx; const map: Record<string, string> = { name: 'name', phone: 'phone', email: 'email', address: 'address', gstin: 'gstin', tagline: 'tagline', productLine: 'product_line' };
    const keys = Object.keys(b);
    return this.db.tx(ctx, async c => {
      if (keys.length) {
        await c.query(`UPDATE businesses SET ${keys.map((k, i) => `${map[k]}=$${i + 2}`).join(',')} WHERE id=$1`, [ctx.businessId, ...keys.map(k => (b as any)[k])]);
        await audit(c, ctx, 'UPDATE', 'businesses', ctx.businessId, null, { fields: keys });
      }
      return (await c.query(`SELECT ${COLS} FROM businesses WHERE id=$1`, [ctx.businessId])).rows[0];
    });
  }
}
