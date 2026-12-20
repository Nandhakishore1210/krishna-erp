'use client';
import { useEffect, useState } from 'react';
import { api, errText, num } from '@/lib/api';
import { can, useMe } from '@/lib/me';

export default function Trips() {
  const me = useMe(); const edit = can(me, 'trips.manage');
  const [trips, setTrips] = useState<any[]>([]); const [users, setUsers] = useState<any[]>([]); const [locs, setLocs] = useState<any[]>([]); const [areas, setAreas] = useState<any[]>([]); const [items, setItems] = useState<any[]>([]);
  const [err, setErr] = useState(''); const [msg, setMsg] = useState(''); const [open, setOpen] = useState<any>(null);
  const [f, setF] = useState({ driverId: '', tripDate: new Date().toISOString().slice(0, 10), vehicleLocationId: '', sourceLocationId: '', areaIds: [] as string[], destinationText: '', instructions: '' });
  const [rows, setRows] = useState<{ itemId: string; qty: string }[]>([{ itemId: '', qty: '' }]);
  const reload = () => api('/trips').then(setTrips).catch(e => setErr(errText(e)));
  useEffect(() => { reload(); Promise.all([api('/locations'), api('/areas'), api('/items')]).then(([l, a, i]) => { setLocs(l); setAreas(a.filter((x: any) => x.is_active)); setItems(i.filter((x: any) => x.kind === 'FINISHED')); }); }, []);
  useEffect(() => { api('/drivers').then(setUsers).catch(() => setUsers([])); }, []);
  const show = (id: string) => api(`/trips/${id}`).then(setOpen).catch(e => setErr(errText(e)));
  async function create(e: React.FormEvent) { e.preventDefault(); setErr(''); setMsg('');
    try { const r = await api('/trips', { method: 'POST', body: { ...f, destinationText: f.destinationText || undefined, instructions: f.instructions || undefined } }); setMsg(`${r.tripNo} created`); reload(); show(r.id); } catch (x) { setErr(errText(x)); } }
  const setRow = (i: number, v: Partial<{ itemId: string; qty: string }>) => setRows(rows.map((r, k) => k === i ? { ...r, ...v } : r));
  const ready = rows.filter(r => r.itemId && Number(r.qty) > 0);
  const dupe = new Set(ready.map(r => r.itemId)).size !== ready.length;
  /** Loads every row in one go (one request, one transaction): either the whole load lands on the vehicle or none of it does. */
  async function doLoad() { setErr(''); setMsg(''); try { await api(`/trips/${open.id}/load`, { method: 'POST', body: { lines: ready.map(r => ({ itemId: r.itemId, qty: r.qty })) } }); setMsg(`Loaded ${ready.length} item(s) on the vehicle`); setRows([{ itemId: '', qty: '' }]); show(open.id); reload(); } catch (x) { setErr(errText(x)); } }
  const [ra, setRa] = useState({ driverId: '', vehicleLocationId: '' });
  async function reassign() { setErr(''); setMsg(''); try { await api(`/trips/${open.id}/reassign`, { method: 'POST', body: { driverId: ra.driverId || undefined, vehicleLocationId: ra.vehicleLocationId || undefined } }); setMsg('Trip reassigned'); setRa({ driverId: '', vehicleLocationId: '' }); show(open.id); reload(); } catch (x) { setErr(errText(x)); } }
  async function cancelTrip() { if (!window.confirm('Cancel this trip? Nothing has been loaded on it.')) return; try { await api(`/trips/${open.id}/cancel`, { method: 'POST' }); setMsg('Trip cancelled'); show(open.id); reload(); } catch (x) { setErr(errText(x)); } }
  const [counts, setCounts] = useState<Record<string, string>>({});
  const wh = () => f.sourceLocationId || locs.find(l => l.type === 'WAREHOUSE')?.id;
  async function close(unload: boolean) { try { await api(`/trips/${open.id}/close`, { method: 'POST', body: unload ? { unloadToLocationId: wh() } : {} }); show(open.id); reload(); } catch (x) { setErr(errText(x)); } }
  /** Count what is physically on the vehicle; anything missing is written off to Wastage and shown as "lost". */
  async function closeCounted() {
    const body = { unloadToLocationId: wh(), counts: open.reconciliation.filter((r: any) => Number(r.closing) > 0).map((r: any) => ({ itemId: r.item_id, qty: counts[r.item_id] ?? r.closing })) };
    try { const r = await api(`/trips/${open.id}/close`, { method: 'POST', body }); setMsg(r.shortages?.length ? `Closed. Shortage written off: ${r.shortages.map((s: any) => `${s.item} ${s.qty}`).join(', ')}` : 'Closed. Count matched the books.'); setCounts({}); show(open.id); reload(); } catch (x) { setErr(errText(x)); } }
  return (<>
    <h2>Trips</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    {edit && <form className="card" onSubmit={create}><h3 style={{ marginTop: 0 }}>Plan a trip</h3><div className="row">
      <div><label>Driver</label><select value={f.driverId} onChange={e => setF({ ...f, driverId: e.target.value })} required><option value="">Select…</option>{users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
      <div><label>Date</label><input type="date" value={f.tripDate} onChange={e => setF({ ...f, tripDate: e.target.value })} required /></div>
      <div><label>Vehicle</label><select value={f.vehicleLocationId} onChange={e => setF({ ...f, vehicleLocationId: e.target.value })} required><option value="">Select…</option>{locs.filter(l => l.type === 'VEHICLE' && l.is_active).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>
      <div><label>Load from</label><select value={f.sourceLocationId} onChange={e => setF({ ...f, sourceLocationId: e.target.value })} required><option value="">Select…</option>{locs.filter(l => ['WAREHOUSE', 'FACTORY', 'DEPOT'].includes(l.type)).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>
      <div><label>Destination</label><input value={f.destinationText} onChange={e => setF({ ...f, destinationText: e.target.value })} /></div></div>
      <label>Areas <span style={{ color: '#667085' }}>— the driver visits them in the order you tick them{f.areaIds.length ? `: ${f.areaIds.map(id => areas.find(a => a.id === id)?.name).join(' → ')}` : ''}</span></label><div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>{areas.map(a => <label key={a.id} style={{ display: 'inline-flex', gap: 4, color: 'inherit' }}>
        <input style={{ width: 'auto' }} type="checkbox" checked={f.areaIds.includes(a.id)} onChange={e => setF({ ...f, areaIds: e.target.checked ? [...f.areaIds, a.id] : f.areaIds.filter(x => x !== a.id) })} />{a.name}</label>)}</div>
      <div><label>Instructions</label><input value={f.instructions} onChange={e => setF({ ...f, instructions: e.target.value })} /></div><div style={{ height: 12 }} /><button disabled={!f.areaIds.length}>Create trip</button></form>}
    <div className="card"><table><thead><tr><th>Trip</th><th>Date</th><th>Driver</th><th>Vehicle</th><th>Areas</th><th>Status</th><th></th></tr></thead><tbody>
      {trips.map(t => <tr key={t.id}><td>{t.trip_no}</td><td>{t.trip_date}</td><td>{t.driver}</td><td>{t.vehicle}</td><td>{(t.areas ?? []).join(', ')}</td><td><span className="pill">{t.status.toLowerCase().replace('_', ' ')}</span></td><td><button className="ghost" onClick={() => show(t.id)}>Open</button></td></tr>)}</tbody></table></div>
    {open && <div className="card"><h3 style={{ marginTop: 0 }}>{open.trip_no} · {open.driver} · <span className="pill">{open.status.toLowerCase().replace('_', ' ')}</span></h3>
      <div>Invoices: <b>{open.sales.invoices}</b> · Invoiced: <b>₹{open.sales.invoiced}</b> · Collected: {open.collected.map((c: any) => `${c.mode} ₹${c.amount}`).join(', ') || '—'}</div>
      {edit && ['ASSIGNED', 'STOCK_LOADED'].includes(open.status) && <div className="card" style={{ background: '#f8fafc', marginTop: 12 }}><b>Change driver / vehicle</b> <span style={{ color: '#667085' }}>— only before the trip starts.</span><div className="row" style={{ marginTop: 8 }}>
        <div><label>New driver</label><select value={ra.driverId} onChange={e => setRa({ ...ra, driverId: e.target.value })}><option value="">Keep {open.driver}</option>{users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
        {open.status === 'ASSIGNED' && <div><label>New vehicle</label><select value={ra.vehicleLocationId} onChange={e => setRa({ ...ra, vehicleLocationId: e.target.value })}><option value="">Keep current</option>{locs.filter(l => l.type === 'VEHICLE' && l.is_active).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>}
        <div><button disabled={!ra.driverId && !ra.vehicleLocationId} onClick={reassign}>Reassign</button>{open.status === 'ASSIGNED' && <> <button className="ghost" onClick={cancelTrip}>Cancel trip</button></>}</div></div></div>}
      {edit && !['COMPLETED', 'CANCELLED'].includes(open.status) && <div className="card" style={{ background: '#f8fafc', marginTop: 12 }}><b>Load the vehicle</b> <span style={{ color: '#667085' }}>— add every product the driver will carry, then load once (oldest expiry first).</span>
        {rows.map((r, i) => <div className="row" key={i} style={{ marginTop: 8 }}>
          <div><label>Product</label><select value={r.itemId} onChange={e => setRow(i, { itemId: e.target.value })}><option value="">Select…</option>{items.map(it => <option key={it.id} value={it.id}>{it.name}</option>)}</select></div>
          <div><label>Quantity ({items.find(it => it.id === r.itemId)?.base_unit ?? 'base unit'})</label><input inputMode="decimal" value={r.qty} onChange={e => setRow(i, { qty: e.target.value })} /></div>
          <div>{rows.length > 1 && <button className="ghost" onClick={() => setRows(rows.filter((_, k) => k !== i))}>Remove</button>}</div></div>)}
        {dupe && <div className="err">The same product is listed twice. Combine them into one row.</div>}
        <div style={{ marginTop: 8 }}><button className="ghost" onClick={() => setRows([...rows, { itemId: '', qty: '' }])}>+ Add another product</button>{' '}
          <button disabled={!ready.length || dupe} onClick={doLoad}>Load {ready.length || ''} item{ready.length === 1 ? '' : 's'} on vehicle</button>{' '}
          <button className="ghost" onClick={() => close(true)}>Close trip &amp; unload unsold</button></div></div>}
      {edit && !['COMPLETED', 'CANCELLED'].includes(open.status) && open.reconciliation.some((r: any) => Number(r.closing) > 0) && <div className="card" style={{ background: '#f8fafc' }}><b>Count &amp; close</b> <span style={{ color: '#667085' }}>— enter what is physically on the vehicle. Missing stock is written off to Wastage.</span>
        <div className="row" style={{ marginTop: 8 }}>{open.reconciliation.filter((r: any) => Number(r.closing) > 0).map((r: any) => <div key={r.item_id}><label>{r.item} (books: {num(r.closing)} {r.base_unit})</label><input inputMode="decimal" value={counts[r.item_id] ?? r.closing} onChange={e => setCounts({ ...counts, [r.item_id]: e.target.value })} /></div>)}
        <div><button onClick={closeCounted}>Close with count</button></div></div></div>}
      <table style={{ marginTop: 12 }}><thead><tr><th>Item</th><th className="n">Loaded</th><th className="n">Sold</th><th className="n">Returned to stock</th><th className="n">Unloaded</th><th className="n">Lost / written off</th><th className="n">On vehicle</th></tr></thead><tbody>
        {open.reconciliation.map((r: any) => <tr key={r.item}><td>{r.item}</td><td className="n">{num(r.loaded)}</td><td className="n">{num(r.sold)}</td><td className="n">{num(r.sale_reversed)}</td><td className="n">{num(r.unloaded)}</td><td className={`n ${Number(r.lost) > 0 ? 'low' : ''}`}>{num(r.lost)}</td><td className="n"><b>{num(r.closing)}</b> {r.base_unit}</td></tr>)}</tbody></table></div>}
  </>);
}
