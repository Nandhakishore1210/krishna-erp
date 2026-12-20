'use client';
import { useEffect, useState } from 'react';
import { api, errText, inr } from '@/lib/api';
import { can, useMe } from '@/lib/me';

export default function Approvals() {
  const me = useMe(); const edit = can(me, 'price.approve');
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState('');
  const load = () => api('/price-overrides?status=PENDING').then(setRows).catch(e => setErr(errText(e)));
  useEffect(() => { load(); }, []);
  async function decide(id: string, decision: string) { const note = window.prompt('Note (optional)') ?? undefined; try { await api(`/price-overrides/${id}/decide`, { method: 'POST', body: { decision, note: note || undefined } }); load(); } catch (x) { setErr(errText(x)); } }
  return (<>
    <h2>Price approvals</h2><p style={{ color: '#667085' }}>Sales below the minimum price are posted immediately and wait here. Rejecting records the decision; cancel the invoice from Invoices if it must be undone.</p>
    {err && <div className="err" role="alert">{err}</div>}
    <div className="card"><table><thead><tr><th>Invoice</th><th>Customer</th><th>Item</th><th className="n">List</th><th className="n">Sold at</th><th>By</th><th></th></tr></thead><tbody>
      {rows.map(r => <tr key={r.id}><td>{r.invoice_no}</td><td>{r.customer}</td><td>{r.item}</td><td className="n">{inr(r.original_price)}</td><td className="n low">{inr(r.modified_price)}</td><td>{r.changed_by_name}</td>
        <td>{edit && <><button onClick={() => decide(r.id, 'APPROVED')}>Approve</button>{' '}<button className="ghost" onClick={() => decide(r.id, 'REJECTED')}>Reject</button></>}</td></tr>)}
      {!rows.length && <tr><td colSpan={7} style={{ color: '#667085' }}>Nothing waiting.</td></tr>}</tbody></table></div>
  </>);
}
