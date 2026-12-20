import { BadRequestException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Query, Req } from '@nestjs/common';
import { Db } from '../db/db.service';
import { LOGO } from './logo-bitmap';

/** paper width -> printable characters per line. "104" is the 4-inch roll. */
const COLS: Record<string, number> = { '58': 32, '80': 48, '104': 64 };
/** Thermal printers use single-byte code pages with no Tamil: anything outside plain ASCII becomes '?'. The ₹ sign is written "Rs". */
const ascii = (s: string) => String(s ?? '').replace(/₹/g, 'Rs').replace(/[^\x20-\x7e]/g, '?');
const money = (v: string | number) => Number(v).toFixed(2);
const wrap = (s: string, w: number) => {
  const out: string[] = []; let cur = '';
  for (let word of ascii(s).split(/\s+/).filter(Boolean)) {
    while (word.length > w) { if (cur) { out.push(cur); cur = ''; } out.push(word.slice(0, w)); word = word.slice(w); }
    if (!word) continue;
    if (cur && (cur + ' ' + word).length > w) { out.push(cur); cur = word; } else cur = cur ? cur + ' ' + word : word;
  }
  if (cur) out.push(cur); return out.length ? out : [''];
};
const two = (l: string, r: string, w: number) => { l = ascii(l); const room = w - r.length - 1; return (l.length > room ? l.slice(0, Math.max(room, 0)) : l.padEnd(room)) + ' ' + r; };
const ddmmyyyy = (d: string) => { const x = new Date(new Date(d).getTime() + 5.5 * 3600e3).toISOString().slice(0, 10); return `${x.slice(8)}/${x.slice(5, 7)}/${x.slice(0, 4)}`; };

export interface Line { t: string; c?: boolean; b?: boolean; logo?: boolean }
/** Receipt in the shop's bill layout (logo, name, address, BILL, items, totals, thanks). Exported for tests. */
export function receiptLines(inv: any, width: number): Line[] {
  const L: Line[] = []; const hr = '-'.repeat(width);
  L.push({ t: '', c: true, logo: true });
  for (const l of wrap(inv.business, width)) L.push({ t: l.toUpperCase(), c: true, b: true });
  if (inv.business_address) for (const l of wrap(inv.business_address, width)) L.push({ t: l, c: true });
  if (inv.business_phone) L.push({ t: `Ph: ${inv.business_phone}`, c: true });
  if (inv.gstin) L.push({ t: `GSTIN: ${inv.gstin}`, c: true });
  L.push({ t: hr }); L.push({ t: 'B I L L', c: true, b: true });
  L.push({ t: two(`Bill No: ${inv.invoice_no ?? inv.provisional_no ?? ''}`, `Date: ${ddmmyyyy(inv.invoice_date)}`, width) });
  for (const l of wrap(`Customer: ${inv.customer}`, width)) L.push({ t: l });
  L.push({ t: hr });
  const qw = 5, rw = width >= 48 ? 9 : 7, aw = width >= 48 ? 10 : 8, nw = width - qw - rw - aw;
  L.push({ t: 'Item'.padEnd(nw) + 'Qty'.padStart(qw) + 'Rate'.padStart(rw) + 'Amount'.padStart(aw), b: true }); L.push({ t: hr });
  let gross = 0, net = 0;
  for (const ln of inv.lines) {
    const q = Number(ln.qty_entered); gross += Number(ln.list_price ?? ln.sold_price) * q; net += Number(ln.line_total);
    const name = wrap(`${ln.item}${ln.pack ? ` (${ln.pack})` : ''}`, nw);
    L.push({ t: name[0].padEnd(nw) + String(q).padStart(qw) + money(ln.sold_price).padStart(rw) + money(ln.line_total).padStart(aw) });
    for (const extra of name.slice(1)) L.push({ t: extra });
  }
  L.push({ t: hr });
  const disc = Math.max(0, gross - net);
  L.push({ t: two('Sub Total', `Rs ${money(disc > 0 ? gross : inv.subtotal ?? net)}`, width) });
  if (disc > 0.004) L.push({ t: two('Discount', `Rs ${money(disc)}`, width) });
  if (Number(inv.tax_total) > 0 && disc <= 0.004) L.push({ t: two('  (incl. GST)', `Rs ${money(inv.tax_total)}`, width) });
  if (Number(inv.round_off) !== 0) L.push({ t: two('Round off', money(inv.round_off), width) });
  L.push({ t: two('TOTAL', `Rs ${money(inv.grand_total)}`, width), b: true });
  const modes = (inv.payments ?? []).map((p: any) => String(p.mode)).filter((v: string, i: number, a: string[]) => a.indexOf(v) === i);
  L.push({ t: two(`Paid by: ${modes.length ? modes.join(' / ') : Number(inv.paid_amount) > 0 ? 'Cash' : 'Credit'}`, `Items: ${inv.lines.length}`, width) });
  if (Number(inv.paid_amount) > 0 && Number(inv.paid_amount) < Number(inv.grand_total)) L.push({ t: two('Paid', `Rs ${money(inv.paid_amount)}`, width) });
  const due = Number(inv.grand_total) - Number(inv.paid_amount); if (due > 0.004) L.push({ t: two('Balance due', `Rs ${money(due)}`, width), b: true });
  L.push({ t: hr }); L.push({ t: 'Thank you! Visit again', c: true });
  if (inv.business_product_line) for (const l of wrap(inv.business_product_line, width)) L.push({ t: l, c: true });
  return L;
}
/** ESC/POS bytes: initialise, logo raster (GS v 0), text with centre/bold, feed, partial cut. Works on standard 58 / 80 / 104 mm printers. */
export function escpos(lines: Line[]): Buffer {
  const parts: Buffer[] = [Buffer.from([0x1b, 0x40])];
  for (const l of lines) {
    if (l.logo) { parts.push(Buffer.from([0x1b, 0x61, 1, 0x1d, 0x76, 0x30, 0, LOGO.width / 8, 0, LOGO.height & 255, LOGO.height >> 8]), LOGO.data, Buffer.from([0x0a])); continue; }
    parts.push(Buffer.from([0x1b, 0x61, l.c ? 1 : 0, 0x1b, 0x45, l.b ? 1 : 0]), Buffer.from(l.t + '\n', 'latin1'));
  }
  parts.push(Buffer.from([0x1b, 0x45, 0, 0x1b, 0x61, 0, 0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x42, 0x00]));
  return Buffer.concat(parts);
}

@Controller('print')
export class PrintController {
  constructor(private db: Db) {}
  /** Admin, managers and drivers: Row-Level Security already limits a driver to their own invoices. */
  @Get('invoice/:id')
  receipt(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Query('paper') paper = '58') {
    const w = COLS[paper]; if (!w) throw new BadRequestException('paper must be 58, 80 or 104');
    return this.db.tx(req.ctx, async c => {
      const inv = (await c.query(
        `SELECT i.*, cu.name AS customer, b.name AS business, b.address AS business_address, b.phone AS business_phone, b.gstin, b.product_line AS business_product_line
         FROM invoices i JOIN customers cu ON cu.id=i.customer_id JOIN businesses b ON b.id=i.business_id WHERE i.id=$1`, [id])).rows[0];
      if (!inv) throw new NotFoundException();
      inv.lines = (await c.query(`SELECT it.name AS item, p.name AS pack, l.qty_entered, l.list_price, l.sold_price, l.line_total FROM invoice_lines l JOIN items it ON it.id=l.item_id JOIN item_packs p ON p.id=l.pack_id WHERE l.invoice_id=$1 ORDER BY it.name`, [id])).rows;
      inv.payments = (await c.query(`SELECT DISTINCT mode FROM customer_payments WHERE invoice_id=$1 AND status='POSTED' AND mode<>'CREDIT_NOTE'`, [id])).rows;
      const lines = receiptLines(inv, w);
      return { paper, columns: w, text: lines.filter(l => !l.logo).map(l => l.t).join('\n'), base64: escpos(lines).toString('base64') };
    });
  }
}
