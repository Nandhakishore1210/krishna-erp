import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { Db, Ctx } from '../db/db.service';
import { Perm, Roles } from '../auth/guards';
import { cfg } from '../config';
import { audit } from '../common/audit';

const requireOn = () => { if (!cfg.FEATURE_WHATSAPP) throw new NotFoundException(); };
export const whatsappConfigured = () => !!(cfg.WHATSAPP_TOKEN && cfg.WHATSAPP_PHONE_NUMBER_ID);
const MAX_ATTEMPTS = 5;

/** One call to the WhatsApp Business Cloud API. Business-started messages must use a Meta-approved template. Never logs the token. */
async function sendTemplate(phone10: string, template: string, params: string[]): Promise<{ id: string }> {
  const res = await fetch(`https://graph.facebook.com/v20.0/${cfg.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    method: 'POST', headers: { Authorization: `Bearer ${cfg.WHATSAPP_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: `91${phone10}`, type: 'template',
      template: { name: template, language: { code: cfg.WHATSAPP_LANG }, components: [{ type: 'body', parameters: params.map(text => ({ type: 'text', text })) }] } }),
    signal: AbortSignal.timeout(15000),
  });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok || !j.messages?.[0]?.id) throw new Error(String(j?.error?.message ?? `WhatsApp API error ${res.status}`).slice(0, 300));
  return { id: j.messages[0].id };
}

@Roles('ADMIN', 'MANAGER')
@Perm('messages.send')
@Controller('messages')
export class MessagesController {
  constructor(private db: Db) {}

  @Get() list(@Req() req: any, @Query('status') status?: string) {
    requireOn();
    if (status && !['QUEUED', 'SENDING', 'SENT', 'FAILED'].includes(status)) throw new BadRequestException('Invalid status');
    return this.db.tx(req.ctx, async c => ({ configured: whatsappConfigured(), rows: (await c.query(
      `SELECT m.id, m.status, m.attempts, m.last_error, m.template, m.to_phone, m.created_at, m.sent_at, cu.name AS customer, i.invoice_no
       FROM message_outbox m LEFT JOIN customers cu ON cu.id=m.customer_id LEFT JOIN invoices i ON m.ref_type='INVOICE' AND i.id=m.ref_id
       WHERE ($1::text IS NULL OR m.status=$1) ORDER BY m.created_at DESC LIMIT 200`, [status ?? null])).rows }));
  }

  /** Queue an invoice for WhatsApp. Needs the customer's consent and a mobile number; the same invoice is never queued twice. */
  @Perm('sales.bill') @Post('invoice/:id')
  async queueInvoice(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    requireOn();
    const ctx: Ctx = req.ctx;
    const queued = await this.db.tx(ctx, async c => {
      const inv = (await c.query(
        `SELECT i.id, i.invoice_no, i.grand_total::text, i.status, cu.id AS customer_id, cu.name, cu.phone, cu.whatsapp_opt_in,
                (SELECT COALESCE(SUM(debit-credit),0)::numeric(14,2)::text FROM party_ledger WHERE party_type='CUSTOMER' AND party_id=cu.id) AS balance
         FROM invoices i JOIN customers cu ON cu.id=i.customer_id WHERE i.id=$1`, [id])).rows[0];
      if (!inv) throw new NotFoundException();
      if (inv.status !== 'POSTED') throw new BadRequestException('Only a posted invoice can be sent');
      if (!inv.phone) throw new BadRequestException('This customer has no mobile number');
      if (!inv.whatsapp_opt_in) throw new BadRequestException('This customer has not agreed to WhatsApp messages. Record their consent on the customer first.');
      const params = [inv.name, inv.invoice_no, inv.grand_total, inv.balance];
      const r = (await c.query(
        `INSERT INTO message_outbox (business_id,customer_id,to_phone,template,params,ref_type,ref_id,created_by) VALUES ($1,$2,$3,$4,$5,'INVOICE',$6,$7)
         ON CONFLICT (business_id, ref_type, ref_id, template) DO NOTHING RETURNING id`, [ctx.businessId, inv.customer_id, inv.phone, cfg.WHATSAPP_TEMPLATE_INVOICE, JSON.stringify(params), id, ctx.userId])).rows[0];
      if (!r) throw new ConflictException('This invoice was already queued for WhatsApp');
      await audit(c, ctx, 'QUEUE', 'message_outbox', r.id, null, { invoice: inv.invoice_no });
      return r.id as string;
    });
    const sent = whatsappConfigured() ? await this.flushWith(ctx, [queued]) : null;
    return { id: queued, configured: whatsappConfigured(), result: sent?.[0] ?? { status: 'QUEUED' } };
  }

  /** Try everything waiting. Safe to call repeatedly or from a scheduler. */
  @Post('flush') async flush(@Req() req: any) {
    requireOn();
    if (!whatsappConfigured()) return { configured: false, results: [] };
    return { configured: true, results: await this.flushWith(req.ctx, null) };
  }
  @Post(':id/retry') async retry(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    requireOn();
    const ctx: Ctx = req.ctx;
    const n = await this.db.tx(ctx, async c => (await c.query(`UPDATE message_outbox SET status='QUEUED', attempts=0, last_error=NULL WHERE id=$1 AND status='FAILED'`, [id])).rowCount);
    if (!n) throw new ConflictException('Only a failed message can be retried');
    return { configured: whatsappConfigured(), results: whatsappConfigured() ? await this.flushWith(ctx, [id]) : [] };
  }

  private async flushWith(ctx: Ctx, only: string[] | null) {
    const claimed = await this.db.tx(ctx, async c => (await c.query(
      `UPDATE message_outbox SET status='SENDING', attempts=attempts+1 WHERE id IN (
         SELECT id FROM message_outbox WHERE status IN ('QUEUED','FAILED') AND attempts < $1 AND ($2::uuid[] IS NULL OR id = ANY($2)) ORDER BY created_at LIMIT 25 FOR UPDATE SKIP LOCKED)
       RETURNING id, to_phone, template, params`, [MAX_ATTEMPTS, only])).rows);
    const results: any[] = [];
    for (const m of claimed) {
      let st = 'SENT', err: string | null = null, pid: string | null = null;
      try { pid = (await sendTemplate(m.to_phone, m.template, m.params)).id; } catch (e: any) { st = 'FAILED'; err = String(e?.message ?? e).slice(0, 300); }
      await this.db.tx(ctx, c => c.query(`UPDATE message_outbox SET status=$2, last_error=$3, provider_message_id=$4, sent_at=CASE WHEN $2='SENT' THEN now() END WHERE id=$1`, [m.id, st, err, pid]));
      results.push({ id: m.id, status: st, error: err });
    }
    return results;
  }
}
