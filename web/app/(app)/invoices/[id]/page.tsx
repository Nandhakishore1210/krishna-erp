'use client';
import { use, useEffect, useState } from 'react';
import { api, errText, inr } from '@/lib/api';
import { Bill, BillFormat, FORMATS, getFormat, printBill, saveFormat } from '@/lib/bill';

export default function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params); const [inv, setInv] = useState<any>(null); const [err, setErr] = useState(''); const [fmt, setFmt] = useState<BillFormat>('a4'); const [note, setNote] = useState('');
  useEffect(() => { setFmt(getFormat()); }, []);
  useEffect(() => {
    api(`/invoices/${id}`).then(r => { setInv(r); if (new URLSearchParams(window.location.search).get('print') === '1') setTimeout(() => printBill(getFormat()), 400); }).catch(e => setErr(errText(e)));
  }, [id]);
  if (err) return <div className="err">{err}</div>; if (!inv) return <p>Loading…</p>;
  const f = FORMATS.find(x => x.id === fmt)!;
  const digits = (inv.customer_phone ?? '').replace(/\D/g, ''); const phone = digits.length === 10 ? '91' + digits : digits;
  // Share a text summary, not a public link: an unauthenticated invoice URL would expose customer data to anyone holding it.
  const text = `${inv.business}\nInvoice ${inv.invoice_no} · ${new Date(inv.invoice_date).toLocaleDateString('en-IN')}\n` +
    inv.lines.map((l: any) => `${l.item} (${l.pack}) x ${Number(l.qty_entered)} = ${inr(l.line_total)}`).join('\n') + `\nTotal: ${inr(inv.grand_total)}\nPaid: ${inr(inv.paid_amount)}\nDue: ${inr(Number(inv.grand_total) - Number(inv.paid_amount))}`;
  async function rawbt() {
    if (!f.paper) { setNote('Choose a thermal size first'); return; }
    try { const r = await api<any>(`/print/invoice/${id}?paper=${f.paper}`); window.location.href = `intent:base64,${r.base64}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`; } catch (x) { setNote(errText(x)); }
  }
  return (<>
    <style>{`@media print { .side, .noprint { display:none !important } .main { padding:0; max-width:none } body { background:#fff } .bill-a4 { border:0 !important; padding:0 !important; max-width:none !important } }`}</style>
    <div className="noprint card"><div className="row">
      <div><label>Bill format</label><select value={fmt} onChange={e => { const v = e.target.value as BillFormat; setFmt(v); saveFormat(v); }}>{FORMATS.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}</select></div>
      <div><button onClick={() => printBill(fmt)}>{fmt === 'a4' ? 'Print / Save as PDF' : 'Print bill'}</button></div>
      <div>{f.paper && <button className="ghost" onClick={rawbt}>Android thermal (RawBT)</button>}</div>
      <div>{phone && <a href={`https://wa.me/${phone}?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer"><button className="ghost">Share on WhatsApp</button></a>}</div></div>
      <div style={{ color: '#667085', fontSize: 13 }}>{fmt === 'a4' ? 'In the print window choose "Save as PDF" to make a PDF.' : 'Set the printer paper to the same size in the print window. Your choice is remembered.'}</div>
      {note && <div className="err">{note}</div>}</div>
    <Bill inv={inv} fmt={fmt} />
  </>);
}
