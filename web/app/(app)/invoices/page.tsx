'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api, errText, inr } from '@/lib/api';
import { can, useMe } from '@/lib/me';

const colour: Record<string, string> = { PAID: '#067647', PARTIAL: '#b54708', UNPAID: '#b42318' };
export default function Invoices() {
  const me = useMe(); const edit = can(me, 'sales.bill');
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState('');
  const load = () => api('/invoices').then(setRows).catch(e => setErr(errText(e)));
  useEffect(() => { load(); }, []);
  async function cancel(id: string) { const reason = window.prompt('Reason for cancelling this invoice?'); if (!reason) return; try { await api(`/invoices/${id}/cancel`, { method: 'POST', body: { reason } }); load(); } catch (x) { setErr(errText(x)); } }
  return (<>
    <h2>Invoices</h2>{err && <div className="err" role="alert">{err}</div>}
    <div className="card"><table><thead><tr><th>No.</th><th>Date</th><th>Customer</th><th>Area</th><th>By</th><th className="n">Total</th><th className="n">Paid</th><th>Status</th><th></th></tr></thead><tbody>
      {rows.map(r => <tr key={r.id} style={r.status === 'CANCELLED' ? { opacity: .5 } : undefined}>
        <td><Link href={`/invoices/${r.id}`}>{r.invoice_no}</Link></td><td>{new Date(r.invoice_date).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</td>
        <td>{r.customer}</td><td>{r.area}</td><td>{r.driver ?? 'Office'}</td><td className="n">{inr(r.grand_total)}</td><td className="n">{inr(r.paid_amount)}</td>
        <td>{r.status === 'CANCELLED' ? <span className="pill">cancelled</span> : <b style={{ color: colour[r.payment_status] }}>{r.payment_status}</b>}{r.credit_limit_exceeded && <span className="pill" title="Sold above the credit limit"> over limit</span>}</td>
        <td>{edit && r.status === 'POSTED' && <button className="ghost" onClick={() => cancel(r.id)}>Cancel</button>}</td></tr>)}</tbody></table></div>
  </>);
}
