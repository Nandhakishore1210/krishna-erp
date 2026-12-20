'use client';
import { useEffect, useState } from 'react';
import { api, errText, inr, num } from '@/lib/api';

const COND = ['SALEABLE', 'DAMAGED', 'EXPIRED'];

export default function Returns() {
  const [status, setStatus] = useState('PENDING_INSPECTION'); const [rows, setRows] = useState<any[]>([]);
  const [open, setOpen] = useState<any>(null); const [insp, setInsp] = useState<Record<string, { condition: string; credit: string }>>({});
  const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  // office "record a return"
  const [customers, setCustomers] = useState<any[]>([]); const [cid, setCid] = useState(''); const [invs, setInvs] = useState<any[]>([]); const [invId, setInvId] = useState('');
  const [inv, setInv] = useState<any>(null); const [qty, setQty] = useState<Record<string, string>>({}); const [rtype, setRtype] = useState('DAMAGED'); const [reason, setReason] = useState(''); const [txn, setTxn] = useState(() => crypto.randomUUID());

  const load = () => api(`/returns?status=${status}`).then(setRows).catch(e => setErr(errText(e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [status]);
  useEffect(() => { api('/customers').then(setCustomers).catch(() => undefined); }, []);
  useEffect(() => { setInvs([]); setInvId(''); setInv(null); if (cid) api(`/invoices?customerId=${cid}&limit=30`).then(r => setInvs(r.filter((i: any) => i.status !== 'CANCELLED'))).catch(e => setErr(errText(e))); }, [cid]);
  useEffect(() => { setInv(null); setQty({}); if (invId) api(`/invoices/${invId}`).then(setInv).catch(e => setErr(errText(e))); }, [invId]);

  async function view(id: string) {
    setErr(''); const r = await api(`/returns/${id}`).catch(e => { setErr(errText(e)); return null; }); if (!r) return;
    setOpen(r); const m: any = {}; for (const l of r.lines) m[l.id] = { condition: l.condition ?? 'SALEABLE', credit: l.credit ?? l.proposed_credit }; setInsp(m);
  }
  async function inspect() {
    setErr('');
    try {
      await api(`/returns/${open.id}/inspect`, { method: 'POST', body: { lines: open.lines.map((l: any) => ({ lineId: l.id, condition: insp[l.id].condition, credit: insp[l.id].credit })) } });
      setMsg(`${open.return_no} inspected`); setOpen(null); load();
    } catch (x) { setErr(errText(x)); }
  }
  async function cancel() {
    const reason = window.prompt('Reason for cancelling this return?'); if (!reason) return;
    try { await api(`/returns/${open.id}/cancel`, { method: 'POST', body: { reason } }); setOpen(null); load(); } catch (x) { setErr(errText(x)); }
  }
  async function record(e: React.FormEvent) {
    e.preventDefault(); setErr('');
    const lines = Object.entries(qty).filter(([, v]) => Number(v) > 0).map(([invoiceLineId, q]) => ({ invoiceLineId, qty: q }));
    if (!lines.length) { setErr('Enter a quantity for at least one line'); return; }
    try {
      const r = await api('/returns', { method: 'POST', body: { clientTxnId: txn, customerId: cid, returnType: rtype, reason: reason || undefined, lines } });
      setMsg(`Return ${r.return_no ?? r.returnNo ?? ''} recorded — awaiting inspection`); setQty({}); setInvId(''); setInv(null); setReason(''); setTxn(crypto.randomUUID()); load();
    } catch (x) { setErr(errText(x)); }
  }

  return (<><h2>Returns</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    <div className="card"><div className="row"><div><label>Show</label><select value={status} onChange={e => { setStatus(e.target.value); setOpen(null); }}><option value="PENDING_INSPECTION">Waiting for inspection</option><option value="INSPECTED">Inspected</option><option value="CANCELLED">Cancelled</option></select></div></div>
      <table><thead><tr><th>No.</th><th>Customer</th><th>Invoice</th><th>Type</th><th className="n">Proposed credit</th><th>By</th><th></th></tr></thead><tbody>
        {rows.map(r => <tr key={r.id}><td>{r.return_no}</td><td>{r.customer}</td><td>{r.invoice_no ?? ''}</td><td>{r.return_type}</td><td className="n">{inr(r.status === 'INSPECTED' ? r.credit_amount : r.proposed_credit)}</td><td>{r.recorded_by}</td><td><button className="ghost" onClick={() => view(r.id)}>Open</button></td></tr>)}
        {!rows.length && <tr><td colSpan={7} style={{ color: '#667085' }}>None.</td></tr>}</tbody></table></div>

    {open && <div className="card"><h3 style={{ marginTop: 0 }}>{open.return_no} · {open.customer}</h3>{open.reason && <p>Reason: {open.reason}</p>}
      <table><thead><tr><th>Item</th><th>Batch</th><th className="n">Qty</th><th>Condition</th><th className="n">Credit ₹</th></tr></thead><tbody>
        {open.lines.map((l: any) => <tr key={l.id}><td>{l.item}</td><td>{l.batch_no ?? ''}</td><td className="n">{num(l.qty_entered)} {l.pack ?? l.base_unit}</td>
          <td>{open.status === 'PENDING_INSPECTION' ? <select value={insp[l.id]?.condition} onChange={e => setInsp({ ...insp, [l.id]: { ...insp[l.id], condition: e.target.value } })}>{COND.map(c => <option key={c}>{c}</option>)}</select> : l.condition}</td>
          <td className="n">{open.status === 'PENDING_INSPECTION' ? <input style={{ width: 90 }} inputMode="decimal" value={insp[l.id]?.credit ?? ''} onChange={e => setInsp({ ...insp, [l.id]: { ...insp[l.id], credit: e.target.value } })} /> : inr(l.credit)}</td></tr>)}</tbody></table>
      {open.status === 'PENDING_INSPECTION' && <><p style={{ color: '#667085' }}>Credit can be lowered from the invoice price, not raised. Saleable goods return to stock; damaged and expired goods are written off.</p>
        <button onClick={inspect}>Confirm inspection</button> <button className="ghost" onClick={cancel}>Cancel return</button> </>} <button className="ghost" onClick={() => setOpen(null)}>Close</button></div>}

    <div className="card"><h3 style={{ marginTop: 0 }}>Record a return (office)</h3>
      <form onSubmit={record}><div className="row"><div><label>Customer</label><select value={cid} onChange={e => setCid(e.target.value)}><option value="">Select…</option>{customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <div><label>Invoice</label><select value={invId} onChange={e => setInvId(e.target.value)}><option value="">Select…</option>{invs.map(i => <option key={i.id} value={i.id}>{i.invoice_no} · {i.invoice_date} · {inr(i.grand_total)}</option>)}</select></div>
        <div><label>Type</label><select value={rtype} onChange={e => setRtype(e.target.value)}>{['DAMAGED', 'EXPIRED', 'UNSOLD', 'OTHER'].map(t => <option key={t}>{t}</option>)}</select></div>
        <div><label>Reason</label><input value={reason} maxLength={200} onChange={e => setReason(e.target.value)} /></div></div>
        {inv && <table><thead><tr><th>Item</th><th className="n">Sold</th><th className="n">Price</th><th className="n">Return qty</th></tr></thead><tbody>
          {inv.lines.map((l: any) => <tr key={l.id}><td>{l.item}</td><td className="n">{num(l.qty_entered)} {l.pack}</td><td className="n">{inr(l.sold_price)}</td>
            <td className="n"><input style={{ width: 80 }} inputMode="decimal" value={qty[l.id] ?? ''} onChange={e => setQty({ ...qty, [l.id]: e.target.value })} /></td></tr>)}</tbody></table>}
        <button disabled={!inv}>Record return</button></form></div></>);
}
