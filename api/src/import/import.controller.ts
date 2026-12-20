import { BadRequestException, Body, Controller, Post, Req } from '@nestjs/common';
import { Db, Ctx } from '../db/db.service';
import { Perm, Roles } from '../auth/guards';
import { ZodPipe, z, nonNegMoney } from '../common/zod';
import { audit } from '../common/audit';

const row = z.object({
  sourceNo: z.union([z.number().int(), z.string().regex(/^\d{1,5}$/)]).optional(),     // S.NO from the master shop list
  name: z.string().trim().max(120).optional(),                                       // used only when there is no sourceNo
  phone: z.string().trim().max(20).optional(), openingBalance: nonNegMoney.optional(), creditLimit: nonNegMoney.optional(), whatsappOptIn: z.boolean().optional(),
}).strict();
const schema = z.object({ dryRun: z.boolean().default(true), openingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), rows: z.array(row).min(1).max(1000) }).strict();

/** Indian mobile numbers arrive as "98765 43210", "+91 98765-43210", "09876543210". Stored as 10 digits. */
export function normalisePhone(raw?: string): string | null {
  if (!raw) return null; let d = raw.replace(/[\s\-().]/g, '');
  if (d.startsWith('+91')) d = d.slice(3); else if (d.startsWith('91') && d.length === 12) d = d.slice(2); else if (d.startsWith('0') && d.length === 11) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}
class Rollback extends Error { constructor(public result: any) { super('rollback'); } }

/** Customer details and opening balances from a spreadsheet. A preview (dryRun) runs the whole import and rolls it back, so what you see is exactly what a real run does;
 *  a real run commits only when EVERY row is valid. Re-running never double-posts an opening balance. */
@Roles('ADMIN', 'MANAGER')
@Perm('data.import')
@Controller('import')
export class ImportController {
  constructor(private db: Db) {}

  @Post('customers')
  async customers(@Req() req: any, @Body(new ZodPipe(schema)) b: z.infer<typeof schema>) {
    const ctx: Ctx = req.ctx;
    if (b.rows.some(r => r.creditLimit !== undefined) && !ctx.permissions.includes('credit.override') && ctx.role !== 'ADMIN') throw new BadRequestException('You are not allowed to set credit limits');
    try {
      return await this.db.tx(ctx, async c => {
        const date = b.openingDate ?? (await c.query('SELECT biz_today()::text d')).rows[0].d;
        const out: any[] = []; let errors = 0, changed = 0; const seenPhones = new Map<string, number>();
        for (const [i, r] of b.rows.entries()) {
          const line = i + 1; const res: any = { line, status: 'OK', changes: [] as string[] };
          const fail = (m: string) => { res.status = 'ERROR'; res.error = m; errors++; out.push(res); };
          let cust: any;
          if (r.sourceNo !== undefined) cust = (await c.query('SELECT * FROM customers WHERE source_ref=$1 FOR UPDATE', [`master-list:${Number(r.sourceNo)}`])).rows[0];
          else if (r.name) {
            const m = (await c.query('SELECT * FROM customers WHERE lower(name)=lower($1) FOR UPDATE', [r.name])).rows;
            if (m.length > 1) { fail(`"${r.name}" matches ${m.length} customers; use the S.NO`); continue; } cust = m[0];
          } else { fail('Each row needs an S.NO or a shop name'); continue; }
          if (!cust) { fail(r.sourceNo !== undefined ? `No customer with S.NO ${r.sourceNo}` : `No customer named "${r.name}"`); continue; }
          res.customer = cust.name; res.customerId = cust.id;

          if (r.phone) {
            const p = normalisePhone(r.phone);
            if (!p) { fail(`"${r.phone}" is not a valid 10 digit mobile number`); continue; }
            if (seenPhones.has(p) && seenPhones.get(p) !== cust.id as any) { fail(`${p} appears twice in this file`); continue; }
            seenPhones.set(p, cust.id);
            if (p !== cust.phone) {
              const dup = (await c.query('SELECT name FROM customers WHERE phone=$1 AND id<>$2', [p, cust.id])).rows[0];
              if (dup) { fail(`${p} already belongs to ${dup.name}`); continue; }
              await c.query('UPDATE customers SET phone=$2, updated_at=now() WHERE id=$1', [cust.id, p]); res.changes.push(`phone ${cust.phone ?? '(none)'} → ${p}`);
            }
          }
          if (r.creditLimit !== undefined && r.creditLimit !== undefined && Number(r.creditLimit) !== Number(cust.credit_limit)) {
            await c.query('UPDATE customers SET credit_limit=$2, updated_at=now() WHERE id=$1', [cust.id, r.creditLimit]); res.changes.push(`credit limit ${cust.credit_limit} → ${r.creditLimit}`);
          }
          if (r.whatsappOptIn !== undefined && r.whatsappOptIn !== cust.whatsapp_opt_in) {
            await c.query('UPDATE customers SET whatsapp_opt_in=$2, whatsapp_opt_in_at=CASE WHEN $2 THEN now() ELSE NULL END WHERE id=$1', [cust.id, r.whatsappOptIn]); res.changes.push(`WhatsApp consent ${r.whatsappOptIn ? 'on' : 'off'}`);
          }
          if (r.openingBalance !== undefined && Number(r.openingBalance) > 0) {
            const ex = (await c.query(`SELECT debit::text FROM party_ledger WHERE party_type='CUSTOMER' AND party_id=$1 AND ref_type='OPENING'`, [cust.id])).rows[0];
            if (ex && Number(ex.debit) !== Number(r.openingBalance)) { fail(`Opening balance was already set to ${ex.debit}; it cannot be changed by import (post an adjustment instead)`); continue; }
            if (!ex) {
              await c.query(`INSERT INTO party_ledger (business_id,party_type,party_id,entry_date,debit,ref_type,ref_id,narration) VALUES ($1,'CUSTOMER',$2,$3::date,$4,'OPENING',$2,'Opening balance (imported)')`, [ctx.businessId, cust.id, date, r.openingBalance]);
              res.changes.push(`opening balance ₹${r.openingBalance}`);
            }
          }
          if (res.changes.length) changed++; else res.status = 'UNCHANGED';
          out.push(res);
        }
        const result = { dryRun: b.dryRun, committed: false, rows: out, summary: { total: b.rows.length, changed, unchanged: out.filter(o => o.status === 'UNCHANGED').length, errors } };
        if (b.dryRun || errors) throw new Rollback(result);
        await audit(c, ctx, 'IMPORT', 'customers', null, null, { rows: b.rows.length, changed });
        result.committed = true; return result;
      });
    } catch (e) { if (e instanceof Rollback) return e.result; throw e; }
  }
}
