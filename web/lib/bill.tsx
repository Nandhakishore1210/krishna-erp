'use client';
import { inr } from '@/lib/api';

export type BillFormat = 'a4' | 't104' | 't80' | 't58';
export const FORMATS: { id: BillFormat; label: string; paper: '104' | '80' | '58' | null; css: string }[] = [
  { id: 'a4', label: 'PDF / A4 invoice', paper: null, css: '@page { size: A4; margin: 10mm }' },
  { id: 't104', label: 'Thermal 4 inch (104 mm)', paper: '104', css: '@page { size: 104mm auto; margin: 3mm }' },
  { id: 't80', label: 'Thermal 3 inch (80 mm)', paper: '80', css: '@page { size: 80mm auto; margin: 3mm }' },
  { id: 't58', label: 'Thermal 2 inch (58 mm)', paper: '58', css: '@page { size: 58mm auto; margin: 2mm }' },
];
const KEY = 'erp.billFormat';
export const getFormat = (): BillFormat => { try { const v = localStorage.getItem(KEY) as BillFormat; return FORMATS.some(f => f.id === v) ? v : 'a4'; } catch { return 'a4'; } };
export const saveFormat = (f: BillFormat) => { try { localStorage.setItem(KEY, f); } catch { /* private mode */ } };
/** Opens the browser print dialog with the page size of the chosen paper. "PDF / A4" prints to PDF from the same dialog. */
export function printBill(f: BillFormat) {
  const st = document.createElement('style'); st.textContent = '@media print { ' + FORMATS.find(x => x.id === f)!.css + ' }'; document.head.appendChild(st);
  window.print(); setTimeout(() => st.remove(), 1500);
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const below100 = (n: number) => n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : '');
const below1000 = (n: number) => (n >= 100 ? ONES[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' : '') : '') + (n % 100 ? below100(n % 100) : '');
/** 1,23,456.50 -> "Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six and Fifty Paise Only" (Indian numbering). */
export function amountInWords(v: string | number): string {
  const total = Math.round(Number(v) * 100); if (!(total > 0)) return 'Rupees Zero Only';
  let rupees = Math.floor(total / 100); const paise = total % 100; const parts: string[] = [];
  for (const [div, name] of [[10000000, 'Crore'], [100000, 'Lakh'], [1000, 'Thousand']] as [number, string][]) { const q = Math.floor(rupees / div); if (q) parts.push(below1000(q) + ' ' + name); rupees %= div; }
  if (rupees) parts.push(below1000(rupees));
  return 'Rupees ' + (parts.join(' ') || 'Zero') + (paise ? ` and ${below100(paise)} Paise` : '') + ' Only';
}

const ddmmyyyy = (d: string) => new Date(d).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' });
function totals(inv: any) {
  const gross = inv.lines.reduce((a: number, l: any) => a + Number(l.list_price ?? l.sold_price) * Number(l.qty_entered), 0);
  const net = inv.lines.reduce((a: number, l: any) => a + Number(l.line_total), 0);
  const discount = Math.max(0, Math.round((gross - net) * 100) / 100);
  return { subtotal: discount > 0 ? gross : net, discount };
}
const payModes = (inv: any) => new Set<string>((inv.payments ?? []).filter((p: any) => p.status === 'POSTED' && p.mode !== 'CREDIT_NOTE').map((p: any) => p.mode));
const BRAND = '#3b2b96', ACCENT = '#da2d1c';

/** A4 invoice in the shop's printed-form layout. */
export function A4Bill({ inv }: { inv: any }) {
  const { subtotal, discount } = totals(inv); const modes = payModes(inv); const unpaid = Number(inv.paid_amount) < Number(inv.grand_total);
  const type = inv.customer_type === 'INDIVIDUAL' ? 'Retail' : 'Wholesale'; const box = (on: boolean) => (on ? '☑' : '☐');
  const rows = [...inv.lines, ...Array.from({ length: Math.max(0, 10 - inv.lines.length) }, () => null)];
  const cell: React.CSSProperties = { padding: '7px 8px', borderBottom: '1px solid #dcdfea', fontSize: 13 };
  return (<div className="bill-a4" style={{ background: '#fff', color: '#1b1b3a', padding: 24, fontSize: 13, maxWidth: 800, margin: '0 auto', border: '1px solid #e4e7ec' }}>
    <div style={{ display: 'flex', gap: 18, alignItems: 'center' }}>
      <img src="/logo.png" alt="" style={{ height: 110 }} />
      <div style={{ flex: 1 }}>
        <div style={{ fontSize: 34, fontWeight: 900, color: '#1e1654', letterSpacing: .5, lineHeight: 1.05, textTransform: 'uppercase' }}>{inv.business}</div>
        {inv.business_tagline && <div style={{ fontWeight: 700, marginTop: 4 }}>{inv.business_tagline}</div>}
        {inv.business_address && <div>{inv.business_address}</div>}
        <div>{[inv.business_phone && `Ph: ${inv.business_phone}`, inv.business_email].filter(Boolean).join(' · ')}</div></div>
      <div style={{ alignSelf: 'flex-start' }}>GSTIN: {inv.gstin ? <b>{inv.gstin}</b> : '____________________'}</div></div>
    <div style={{ borderTop: `3px solid ${ACCENT}`, margin: '14px 0' }} />
    <div style={{ fontSize: 26, fontWeight: 800, color: BRAND, letterSpacing: 2, margin: '0 0 8px' }}>INVOICE{inv.status === 'CANCELLED' ? <span style={{ color: ACCENT }}> — CANCELLED</span> : null}</div>
    <div style={{ display: 'flex', gap: 24 }}>
      <div style={{ flex: 1 }}><div style={{ fontWeight: 800, letterSpacing: 1, fontSize: 12 }}>BILL TO</div>
        <div style={{ lineHeight: 1.8 }}><div>Name: <b>{inv.customer}</b></div><div>Address: {inv.customer_address ?? inv.area ?? ''}</div><div>Phone: {inv.customer_phone ?? ''}</div></div></div>
      <div style={{ flex: 1 }}><div style={{ fontWeight: 800, letterSpacing: 1, fontSize: 12 }}>INVOICE DETAILS</div>
        <div style={{ lineHeight: 1.8 }}><div>Bill No.: <b>{inv.invoice_no}</b></div><div>Date: {ddmmyyyy(inv.invoice_date)}</div><div>Type: {box(type === 'Wholesale')} Wholesale {box(type === 'Retail')} Retail {box(false)} Order</div></div></div></div>
    <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 14 }}>
      <thead><tr style={{ background: BRAND, color: '#fff' }}>{['S.No', 'Description of goods', 'Qty', 'Unit', 'Rate (₹)', 'Amount (₹)'].map((h, i) => <th key={h} style={{ ...cell, color: '#fff', textAlign: i >= 2 && i !== 3 ? 'right' : 'left', borderBottom: 0 }}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((l: any, i: number) => <tr key={i} style={{ height: 34 }}>
        <td style={{ ...cell, color: '#6b6f8a', width: 44 }}>{i + 1}</td><td style={cell}>{l?.item}</td><td style={{ ...cell, textAlign: 'right' }}>{l ? Number(l.qty_entered) : ''}</td><td style={cell}>{l?.pack}</td>
        <td style={{ ...cell, textAlign: 'right' }}>{l ? Number(l.sold_price).toFixed(2) : ''}</td><td style={{ ...cell, textAlign: 'right' }}>{l ? Number(l.line_total).toFixed(2) : ''}</td></tr>)}</tbody></table>
    <div style={{ display: 'flex', gap: 24, marginTop: 14 }}>
      <div style={{ flex: 1 }}><div style={{ fontWeight: 800, letterSpacing: 1, fontSize: 12 }}>AMOUNT IN WORDS</div><div style={{ minHeight: 48, borderBottom: '1px dotted #888', padding: '6px 0' }}>{amountInWords(inv.grand_total)}</div>
        <div style={{ marginTop: 10 }}>Payment: {box(modes.has('CASH'))} Cash {box(modes.has('UPI') || modes.has('BANK'))} UPI/Bank {box(unpaid)} Credit</div></div>
      <div style={{ width: 280 }}>
        {[['Sub total', subtotal], ...(discount > 0 ? [['Discount', -discount]] : []), ...(Number(inv.round_off) ? [['Round off', Number(inv.round_off)]] : [])].map(([l, v]: any) => <div key={l} style={{ display: 'flex', justifyContent: 'space-between', ...cell }}><span>{l}</span><span>{v < 0 ? '− ' : ''}{inr(Math.abs(v))}</span></div>)}
        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '9px 8px', background: BRAND, color: '#fff', fontWeight: 800, fontSize: 16 }}><span>GRAND TOTAL</span><span>{inr(inv.grand_total)}</span></div>
        {Number(inv.paid_amount) > 0 && <div style={{ display: 'flex', justifyContent: 'space-between', ...cell }}><span>Paid</span><span>{inr(inv.paid_amount)}</span></div>}
        {unpaid && <div style={{ display: 'flex', justifyContent: 'space-between', ...cell, color: ACCENT, fontWeight: 700 }}><span>Balance due</span><span>{inr(Number(inv.grand_total) - Number(inv.paid_amount))}</span></div>}</div></div>
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginTop: 36 }}>
      <div style={{ color: '#4a4d6a' }}>Goods once sold cannot be taken back. Thank you for your business!</div>
      <div style={{ textAlign: 'center', minWidth: 220 }}><div style={{ fontWeight: 700 }}>For {String(inv.business).toUpperCase()}</div><div style={{ height: 44 }} /><div style={{ borderTop: `1px solid ${BRAND}`, paddingTop: 4, color: '#4a4d6a' }}>Authorised Signatory</div></div></div>
    {inv.business_product_line && <div style={{ marginTop: 18, paddingTop: 8, borderTop: '1px solid #dcdfea', fontSize: 11, color: '#6b6f8a', textAlign: 'center' }}>{inv.business_product_line}</div>}
  </div>);
}

/** Roll-paper bill (4 / 3 / 2 inch) in the shop's thermal layout: black and white, monospace. */
export function ThermalBill({ inv, fmt }: { inv: any; fmt: BillFormat }) {
  const w = fmt === 't104' ? 98 : fmt === 't80' ? 72 : 48; const small = fmt === 't58'; const { subtotal, discount } = totals(inv); const modes = [...payModes(inv)];
  const dash: React.CSSProperties = { borderTop: '1px dashed #000', margin: '6px 0' }; const row: React.CSSProperties = { display: 'flex', justifyContent: 'space-between' };
  return (<div className="bill-thermal" style={{ width: `${w}mm`, margin: '0 auto', background: '#fff', color: '#000', fontFamily: '"Courier New", ui-monospace, monospace', fontSize: small ? 11 : 13, lineHeight: 1.35, padding: '4px 2px' }}>
    <div style={{ textAlign: 'center' }}>
      <img src="/logo.png" alt="" style={{ height: small ? 60 : 84, filter: 'grayscale(1) contrast(1.8)' }} />
      <div style={{ fontWeight: 900, fontSize: small ? 15 : 20, textTransform: 'uppercase', lineHeight: 1.1, margin: '4px 0' }}>{inv.business}</div>
      {inv.business_address && <div>{inv.business_address}</div>}{inv.business_phone && <div>Ph: {inv.business_phone}</div>}{inv.gstin && <div>GSTIN: {inv.gstin}</div>}</div>
    <div style={dash} /><div style={{ textAlign: 'center', fontWeight: 900, letterSpacing: 4 }}>BILL</div>
    <div style={row}><span>Bill No: {inv.invoice_no}</span><span>Date: {ddmmyyyy(inv.invoice_date)}</span></div><div>Customer: {inv.customer}</div><div style={dash} />
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'inherit' }}><thead><tr style={{ borderBottom: '1px solid #000' }}><th style={{ textAlign: 'left', padding: 0 }}>Item</th><th style={{ textAlign: 'right', padding: 0 }}>Qty</th><th style={{ textAlign: 'right', padding: 0 }}>Rate</th><th style={{ textAlign: 'right', padding: 0 }}>Amount</th></tr></thead>
      <tbody>{inv.lines.map((l: any) => <tr key={l.id ?? l.item + l.pack} style={{ verticalAlign: 'top' }}><td style={{ padding: '2px 0', border: 0 }}>{l.item} <span style={{ fontSize: '85%' }}>({l.pack})</span></td><td style={{ textAlign: 'right', padding: '2px 0 2px 4px', border: 0 }}>{Number(l.qty_entered)}</td><td style={{ textAlign: 'right', padding: '2px 0 2px 4px', border: 0 }}>{Number(l.sold_price).toFixed(2)}</td><td style={{ textAlign: 'right', padding: '2px 0 2px 4px', border: 0 }}>{Number(l.line_total).toFixed(2)}</td></tr>)}</tbody></table>
    <div style={dash} /><div style={row}><span>Sub Total</span><span>₹ {subtotal.toFixed(2)}</span></div>
    {discount > 0 && <div style={row}><span>Discount</span><span>₹ {discount.toFixed(2)}</span></div>}
    {Number(inv.round_off) !== 0 && <div style={row}><span>Round off</span><span>₹ {Number(inv.round_off).toFixed(2)}</span></div>}
    <div style={{ borderTop: '2px solid #000', marginTop: 4, paddingTop: 4, ...row, fontWeight: 900, fontSize: small ? 15 : 19 }}><span>TOTAL</span><span>₹ {Number(inv.grand_total).toFixed(2)}</span></div>
    <div style={dash} /><div style={row}><span>Paid by: {modes.length ? modes.map(m => m === 'CASH' ? 'Cash' : m === 'UPI' ? 'UPI' : 'Bank').join(' / ') : Number(inv.paid_amount) > 0 ? 'Cash' : 'Credit'}</span><span>Items: {inv.lines.length}</span></div>
    {Number(inv.grand_total) - Number(inv.paid_amount) > 0.004 && <div style={{ ...row, fontWeight: 900 }}><span>Balance due</span><span>₹ {(Number(inv.grand_total) - Number(inv.paid_amount)).toFixed(2)}</span></div>}
    <div style={dash} /><div style={{ textAlign: 'center' }}><div>Thank you! Visit again</div>{inv.business_product_line && <div style={{ fontSize: '85%' }}>{inv.business_product_line}</div>}</div>
  </div>);
}

export const Bill = ({ inv, fmt }: { inv: any; fmt: BillFormat }) => fmt === 'a4' ? <A4Bill inv={inv} /> : <ThermalBill inv={inv} fmt={fmt} />;
