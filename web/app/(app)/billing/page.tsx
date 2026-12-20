'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { api, errText, inr } from '@/lib/api';
import { can, useMe } from '@/lib/me';
import { BillFormat, FORMATS, getFormat, saveFormat } from '@/lib/bill';

export default function Billing() {
  const me = useMe(); const allowed = can(me, 'sales.bill'); const override = can(me, 'credit.override');
  const [customers, setCustomers] = useState<any[]>([]); const [catalog, setCatalog] = useState<any[]>([]); const [locs, setLocs] = useState<any[]>([]);
  const [cid, setCid] = useState(''); const [q, setQ] = useState(''); const [loc, setLoc] = useState(''); const [cart, setCart] = useState<Record<string, { qty: string; price: string }>>({});
  const [pay, setPay] = useState({ amount: '', mode: 'CASH' }); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [done, setDone] = useState<any>(null);
  const [txn, setTxn] = useState(() => crypto.randomUUID()); const [needOverride, setNeedOverride] = useState(false);
  const canAddCustomer = can(me, 'customers.manage'); const [areas, setAreas] = useState<any[]>([]); const [showNew, setShowNew] = useState(false);
  const [nc, setNc] = useState({ name: '', phone: '', type: 'SHOP', areaId: '', address: '' }); const [fmt, setFmt] = useState<BillFormat>('a4');
  useEffect(() => { setFmt(getFormat()); if (canAddCustomer) api('/areas').then(setAreas).catch(() => undefined); }, [canAddCustomer]);
  async function addCustomer(e: React.FormEvent) {
    e.preventDefault(); setErr('');
    try {
      const c = await api('/customers', { method: 'POST', body: { type: nc.type, name: nc.name.trim(), areaId: nc.areaId, phone: nc.phone.trim() || undefined, address: nc.address.trim() || undefined } });
      setCustomers(await api('/customers')); setCid(c.id); setShowNew(false); setNc({ name: '', phone: '', type: 'SHOP', areaId: nc.areaId, address: '' });
    } catch (x) { setErr(errText(x)); }
  }
  useEffect(() => { Promise.all([api('/customers'), api('/catalog'), api('/locations')]).then(([c, k, l]) => { setCustomers(c); setCatalog(k); setLocs(l.filter((x: any) => ['WAREHOUSE', 'FACTORY', 'DEPOT', 'VEHICLE'].includes(x.type))); }).catch(e => setErr(errText(e))); }, []);
  const cust = customers.find(c => c.id === cid);
  const listPrice = (p: any) => Number(cust?.type === 'INDIVIDUAL' ? p.price_individual : p.price_shop);
  const lines = Object.entries(cart).filter(([, v]) => Number(v.qty) > 0);
  const total = useMemo(() => lines.reduce((a, [id, v]) => a + Number(v.qty) * Number(v.price || listPrice(catalog.find(p => p.pack_id === id))), 0), [cart, cust, catalog]);   // preview only: the server computes the invoice
  async function submit() {
    setBusy(true); setErr('');
    try {
      const r = await api('/invoices', { method: 'POST', body: { customerId: cid, locationId: loc, clientTxnId: txn, overrideCredit: needOverride || undefined,
        lines: lines.map(([packId, v]) => ({ packId, qty: v.qty, soldPrice: v.price || undefined })), payment: Number(pay.amount) > 0 ? { amount: pay.amount, mode: pay.mode } : undefined } });
      setDone(r); setCart({}); setPay({ amount: '', mode: 'CASH' }); setTxn(crypto.randomUUID()); setNeedOverride(false);
    } catch (x: any) { setErr(errText(x)); if (x?.message?.startsWith('Credit limit') && override) setNeedOverride(true); } finally { setBusy(false); }
  }
  if (!allowed) return <><h2>Quick Billing</h2><p>You do not have permission to create invoices.</p></>;
  return (<>
    <h2>Quick Billing</h2>{err && <div className="err" role="alert">{err}</div>}
    {done && <div className="card okmsg">Invoice <b>{done.invoiceNo}</b> posted — {inr(done.grandTotal)} ({done.paymentStatus}). <div className="row" style={{ marginTop: 8 }}><div><label>Bill format</label><select value={fmt} onChange={e => { const v = e.target.value as BillFormat; setFmt(v); saveFormat(v); }}>{FORMATS.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}</select></div>
      <div><Link href={`/invoices/${done.id}?print=1`}><button>{fmt === 'a4' ? 'Print / Save PDF' : 'Print bill'}</button></Link></div><div><Link href={`/invoices/${done.id}`}><button className="ghost">Preview</button></Link></div></div></div>}
    <div className="card"><div className="row">
      <div><label>Customer</label><select value={cid} onChange={e => setCid(e.target.value)}><option value="">Select…</option>{customers.map(c => <option key={c.id} value={c.id}>{c.name}{Number(c.outstanding) > 0 ? ` (owes ${inr(c.outstanding)})` : ''}</option>)}</select></div>
      <div><label>Stock from</label><select value={loc} onChange={e => setLoc(e.target.value)}><option value="">Select…</option>{locs.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div></div>
      {canAddCustomer && <div><button type="button" className="ghost" onClick={() => setShowNew(!showNew)}>{showNew ? 'Cancel new customer' : '+ New customer'}</button></div>}
      {showNew && <form onSubmit={addCustomer} className="card" style={{ background: '#f6f5fd' }}><div className="row">
        <div><label>Name</label><input required value={nc.name} onChange={e => setNc({ ...nc, name: e.target.value })} /></div>
        <div><label>Phone</label><input inputMode="tel" value={nc.phone} onChange={e => setNc({ ...nc, phone: e.target.value })} /></div>
        <div><label>Type</label><select value={nc.type} onChange={e => setNc({ ...nc, type: e.target.value })}><option value="SHOP">Shop (wholesale)</option><option value="INDIVIDUAL">Individual (retail)</option></select></div>
        <div><label>Area</label><select required value={nc.areaId} onChange={e => setNc({ ...nc, areaId: e.target.value })}><option value="">Select…</option>{areas.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></div>
        <div><label>Address</label><input value={nc.address} onChange={e => setNc({ ...nc, address: e.target.value })} /></div></div><button>Add and select</button></form>}
      {cust && Number(cust.credit_limit) > 0 && <div style={{ color: '#667085' }}>Credit limit {inr(cust.credit_limit)} · outstanding {inr(cust.outstanding ?? 0)}</div>}</div>
    <div className="card"><div style={{ maxWidth: 280, marginBottom: 8 }}><label>Find product</label><input value={q} onChange={e => setQ(e.target.value)} /></div>
      <table><thead><tr><th>Product</th><th>Pack</th><th className="n">Price</th><th>Qty</th><th>Override ₹</th></tr></thead><tbody>
        {catalog.filter(p => !q || `${p.item_name} ${p.pack_name}`.toLowerCase().includes(q.toLowerCase())).map(p => <tr key={p.pack_id}><td>{p.item_name}</td><td>{p.pack_name}</td><td className="n">{inr(listPrice(p))}</td>
          <td><input style={{ width: 90 }} inputMode="decimal" value={cart[p.pack_id]?.qty ?? ''} placeholder={p.is_loose ? p.base_unit : 'packs'} onChange={e => setCart({ ...cart, [p.pack_id]: { qty: e.target.value, price: cart[p.pack_id]?.price ?? '' } })} /></td>
          <td><input style={{ width: 90 }} inputMode="decimal" value={cart[p.pack_id]?.price ?? ''} onChange={e => setCart({ ...cart, [p.pack_id]: { qty: cart[p.pack_id]?.qty ?? '', price: e.target.value } })} /></td></tr>)}</tbody></table></div>
    <div className="card"><div className="row"><div><label>Paid now ₹</label><input inputMode="decimal" value={pay.amount} onChange={e => setPay({ ...pay, amount: e.target.value })} /></div>
      <div><label>Mode</label><select value={pay.mode} onChange={e => setPay({ ...pay, mode: e.target.value })}><option>CASH</option><option>UPI</option><option>BANK</option></select></div>
      <div><label>Estimated total</label><b style={{ fontSize: 22 }}>{inr(total)}</b></div></div>
      {needOverride && <label style={{ display: 'flex', gap: 6, color: '#b42318' }}><input style={{ width: 'auto' }} type="checkbox" checked readOnly />Bill above the credit limit (will be logged) — press Post again</label>}
      <button disabled={busy || !cid || !loc || !lines.length} onClick={submit}>{busy ? 'Posting…' : 'Post invoice'}</button></div>
  </>);
}
