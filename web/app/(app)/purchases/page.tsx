'use client';
import { useEffect, useState } from 'react';
import { api, errText, inr } from '@/lib/api';
import { can, useMe } from '@/lib/me';

const blank = () => ({ itemId: '', qty: '', rate: '', batchNo: '', expiryDate: '' });
export default function Purchases() {
  const me = useMe(); const edit = can(me, 'purchase.manage');
  const [list, setList] = useState<any[]>([]); const [vendors, setVendors] = useState<any[]>([]); const [items, setItems] = useState<any[]>([]); const [locs, setLocs] = useState<any[]>([]);
  const [err, setErr] = useState(''); const [msg, setMsg] = useState(''); const [busy, setBusy] = useState(false);
  const [h, setH] = useState({ vendorId: '', billNo: '', billDate: new Date().toISOString().slice(0, 10), locationId: '' });
  const [lines, setLines] = useState([blank()]); const [txn, setTxn] = useState(() => crypto.randomUUID());
  const [vn, setVn] = useState(''); const [pay, setPay] = useState({ vendorId: '', amount: '', mode: 'CASH' });
  const load = () => Promise.all([api('/purchases'), api('/vendors')]).then(([p, v]) => { setList(p); setVendors(v); }).catch(e => setErr(errText(e)));
  useEffect(() => { load(); Promise.all([api('/items'), api('/locations')]).then(([i, l]) => { setItems(i); setLocs(l.filter((x: any) => ['WAREHOUSE', 'FACTORY', 'DEPOT'].includes(x.type))); }); }, []);
  const set = (i: number, k: string, v: string) => setLines(lines.map((l, j) => j === i ? { ...l, [k]: v } : l));
  async function submit(e: React.FormEvent) {
    e.preventDefault(); if (busy) return; setBusy(true); setErr(''); setMsg('');
    try {
      const r = await api('/purchases', { method: 'POST', body: { ...h, clientTxnId: txn, lines: lines.map(l => ({ itemId: l.itemId, qty: l.qty, rate: l.rate, batchNo: l.batchNo || undefined, expiryDate: l.expiryDate || undefined })) } });
      setMsg(`${r.purchaseNo} posted — ${inr(r.total)}`); setLines([blank()]); setH({ ...h, billNo: '' }); setTxn(crypto.randomUUID()); load();   // new id only after success, so a retry after a network error is safe
    } catch (x) { setErr(errText(x)); } finally { setBusy(false); }
  }
  async function cancel(id: string) {
    const reason = window.prompt('Reason for cancelling this purchase?'); if (!reason) return;
    try { await api(`/purchases/${id}/cancel`, { method: 'POST', body: { reason } }); load(); } catch (x) { setErr(errText(x)); }
  }
  async function addVendor(e: React.FormEvent) { e.preventDefault(); try { await api('/vendors', { method: 'POST', body: { name: vn } }); setVn(''); load(); } catch (x) { setErr(errText(x)); } }
  async function payVendor(e: React.FormEvent) { e.preventDefault(); try { await api(`/vendors/${pay.vendorId}/payments`, { method: 'POST', body: { amount: pay.amount, mode: pay.mode } }); setPay({ ...pay, amount: '' }); setMsg('Payment recorded'); load(); } catch (x) { setErr(errText(x)); } }
  return (<>
    <h2>Purchases</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    {edit && <form className="card" onSubmit={submit}><h3 style={{ marginTop: 0 }}>New purchase bill</h3>
      <div className="row">
        <div><label>Vendor</label><select value={h.vendorId} onChange={e => setH({ ...h, vendorId: e.target.value })} required><option value="">Select…</option>{vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select></div>
        <div><label>Vendor bill no.</label><input value={h.billNo} onChange={e => setH({ ...h, billNo: e.target.value })} required /></div>
        <div><label>Bill date</label><input type="date" value={h.billDate} onChange={e => setH({ ...h, billDate: e.target.value })} required /></div>
        <div><label>Receive into</label><select value={h.locationId} onChange={e => setH({ ...h, locationId: e.target.value })} required><option value="">Select…</option>{locs.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>
      </div>
      {lines.map((l, i) => { const it = items.find(x => x.id === l.itemId); return (
        <div className="row" key={i}>
          <div><label>Item</label><select value={l.itemId} onChange={e => set(i, 'itemId', e.target.value)} required><option value="">Select…</option>{items.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
          <div><label>Qty ({it?.base_unit ?? 'unit'})</label><input inputMode="decimal" value={l.qty} onChange={e => set(i, 'qty', e.target.value)} required /></div>
          <div><label>Rate ₹ / {it?.base_unit ?? 'unit'}</label><input inputMode="decimal" value={l.rate} onChange={e => set(i, 'rate', e.target.value)} required /></div>
          {it?.track_batch && <div><label>Batch no.</label><input value={l.batchNo} onChange={e => set(i, 'batchNo', e.target.value)} required /></div>}
          {it?.track_batch && <div><label>Expiry</label><input type="date" value={l.expiryDate} onChange={e => set(i, 'expiryDate', e.target.value)} /></div>}
          {lines.length > 1 && <div><button type="button" className="ghost" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button></div>}
        </div>); })}
      <button type="button" className="ghost" onClick={() => setLines([...lines, blank()])}>+ Add line</button>{' '}<button disabled={busy}>{busy ? 'Posting…' : 'Post purchase'}</button></form>}
    <div className="card"><h3 style={{ marginTop: 0 }}>Vendors</h3>
      <table><thead><tr><th>Vendor</th><th className="n">We owe</th></tr></thead><tbody>{vendors.map(v => <tr key={v.id}><td>{v.name}</td><td className="n">{inr(v.payable)}</td></tr>)}</tbody></table>
      {edit && <div className="row" style={{ marginTop: 12 }}>
        <form onSubmit={addVendor} style={{ display: 'flex', gap: 8 }}><input placeholder="New vendor name" value={vn} onChange={e => setVn(e.target.value)} required /><button>Add</button></form>
        <form onSubmit={payVendor} style={{ display: 'flex', gap: 8 }}>
          <select value={pay.vendorId} onChange={e => setPay({ ...pay, vendorId: e.target.value })} required><option value="">Pay vendor…</option>{vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select>
          <input placeholder="₹" inputMode="decimal" value={pay.amount} onChange={e => setPay({ ...pay, amount: e.target.value })} required />
          <select value={pay.mode} onChange={e => setPay({ ...pay, mode: e.target.value })}><option>CASH</option><option>UPI</option><option>BANK</option></select><button>Pay</button></form></div>}</div>
    <div className="card"><table><thead><tr><th>No.</th><th>Date</th><th>Vendor</th><th>Bill</th><th>Into</th><th className="n">Total</th><th></th></tr></thead><tbody>
      {list.map(p => <tr key={p.id}><td>{p.purchase_no}</td><td>{p.bill_date}</td><td>{p.vendor}</td><td>{p.bill_no}</td><td>{p.location}</td><td className="n">{inr(p.total)}</td>
        <td>{p.status === 'CANCELLED' ? <span className="pill">cancelled</span> : edit && <button className="ghost" onClick={() => cancel(p.id)}>Cancel</button>}</td></tr>)}</tbody></table></div>
  </>);
}
