'use client';
import { useEffect, useState } from 'react';
import { api, errText, num } from '@/lib/api';
import { can, useMe } from '@/lib/me';

export default function Stock() {
  const me = useMe(); const adj = can(me, 'stock.adjust');
  const [rows, setRows] = useState<any[]>([]); const [items, setItems] = useState<any[]>([]); const [locs, setLocs] = useState<any[]>([]);
  const [err, setErr] = useState(''); const [msg, setMsg] = useState(''); const [loc, setLoc] = useState('');
  const mins = can(me, 'masters.manage'); const [am, setAm] = useState<any[]>([]); const [mf, setMf] = useState({ locationId: '', itemId: '', minQty: '' });
  const loadMins = () => api('/stock/area-minimums').then(setAm).catch(() => undefined);
  useEffect(() => { loadMins(); }, []);
  async function saveMin(e: React.FormEvent) { e.preventDefault(); setErr(''); setMsg(''); try { await api('/stock/area-minimums', { method: 'PUT', body: mf }); setMsg(Number(mf.minQty) === 0 ? 'Minimum cleared' : 'Minimum saved'); setMf({ ...mf, minQty: '' }); loadMins(); } catch (x) { setErr(errText(x)); } }
  const [f, setF] = useState({ locationId: '', itemId: '', qtyDelta: '', reason: 'OPENING', note: '', unitCost: '', batchNo: '', expiryDate: '', batchId: '' });
  const load = () => api(`/stock/on-hand${loc ? `?locationId=${loc}` : ''}`).then(setRows).catch(e => setErr(errText(e)));
  useEffect(() => { Promise.all([api('/items'), api('/locations')]).then(([i, l]) => { setItems(i); setLocs(l); }).catch(e => setErr(errText(e))); }, []);
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [loc]);
  const item = items.find(i => i.id === f.itemId); const sign = f.reason === 'OPENING' ? 1 : f.reason === 'ADJUSTMENT' ? 0 : -1;
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setErr(''); setMsg('');
    const q = f.qtyDelta.replace('-', ''); const delta = sign === 0 ? f.qtyDelta : (sign < 0 ? `-${q}` : q);
    try {
      const r = await api('/stock/adjustments', { method: 'POST', body: { locationId: f.locationId, itemId: f.itemId, qtyDelta: delta, reason: f.reason, note: f.note,
        unitCost: f.unitCost || undefined, batchNo: f.batchNo || undefined, expiryDate: f.expiryDate || undefined, batchId: f.batchId || undefined } });
      setMsg(`Posted ${r.adjNo}`); setF({ ...f, qtyDelta: '', note: '' }); load();
    } catch (x) { setErr(errText(x)); }
  }
  return (<>
    <h2>Inventory</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    {adj && <form className="card" onSubmit={submit}><h3 style={{ marginTop: 0 }}>Opening stock / adjustment</h3>
      <div className="row">
        <div><label>Location</label><select value={f.locationId} onChange={e => setF({ ...f, locationId: e.target.value })} required><option value="">Select…</option>{locs.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>
        <div><label>Item</label><select value={f.itemId} onChange={e => setF({ ...f, itemId: e.target.value, batchId: '' })} required><option value="">Select…</option>{items.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}</select></div>
        <div><label>Reason</label><select value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })}><option value="OPENING">Opening stock (+)</option><option value="DAMAGE">Damaged (−)</option><option value="EXPIRY">Expired (−)</option><option value="WASTAGE">Wastage (−)</option><option value="ADJUSTMENT">Count correction (+/−)</option></select></div>
        <div><label>Quantity ({item?.base_unit ?? 'base unit'})</label><input inputMode="decimal" value={f.qtyDelta} onChange={e => setF({ ...f, qtyDelta: e.target.value })} required /></div>
        {f.reason === 'OPENING' && <div><label>Cost per unit ₹</label><input inputMode="decimal" value={f.unitCost} onChange={e => setF({ ...f, unitCost: e.target.value })} /></div>}
        {item?.track_batch && <div><label>Batch no.</label><input value={f.batchNo} onChange={e => setF({ ...f, batchNo: e.target.value })} /></div>}
        {item?.track_batch && f.reason !== 'OPENING' && <div><label>Existing batch</label><select value={f.batchId} onChange={e => setF({ ...f, batchId: e.target.value })}><option value="">—</option>{rows.filter(r => r.item_id === f.itemId && r.batch_id && r.location_id === f.locationId).map(r => <option key={r.batch_id} value={r.batch_id}>{r.batch_no} ({num(r.qty)})</option>)}</select></div>}
        <div><label>Note (required)</label><input value={f.note} onChange={e => setF({ ...f, note: e.target.value })} required /></div>
      </div><button>Post</button></form>}
    <div className="card"><div style={{ maxWidth: 260, marginBottom: 12 }}><label>Filter by location</label><select value={loc} onChange={e => setLoc(e.target.value)}><option value="">All locations</option>{locs.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>
      <table><thead><tr><th>Item</th><th>Location</th><th>Batch</th><th>Expiry</th><th className="n">Qty</th></tr></thead><tbody>
        {rows.map((r, i) => { const low = Number(r.min_stock) > 0 && Number(r.qty) < Number(r.min_stock);
          return <tr key={i}><td>{r.item}</td><td>{r.location}</td><td>{r.batch_no ?? '—'}</td><td>{r.expiry_date?.slice(0, 10) ?? '—'}</td><td className={`n ${low ? 'low' : ''}`}>{num(r.qty)} {r.base_unit}</td></tr>; })}
        {!rows.length && <tr><td colSpan={5} style={{ color: '#667085' }}>No stock recorded yet. Post opening stock above.</td></tr>}</tbody></table></div>
    <div className="card"><h3 style={{ marginTop: 0 }}>Minimum stock by area / location</h3>
      {mins && <form onSubmit={saveMin}><div className="row">
        <div><label>Area / location</label><select required value={mf.locationId} onChange={e => setMf({ ...mf, locationId: e.target.value })}><option value="">Select…</option>{locs.filter(l => l.is_active).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>
        <div><label>Item</label><select required value={mf.itemId} onChange={e => setMf({ ...mf, itemId: e.target.value })}><option value="">Select…</option>{items.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}</select></div>
        <div><label>Minimum ({items.find(i => i.id === mf.itemId)?.base_unit ?? 'base unit'}) — 0 clears</label><input required inputMode="decimal" value={mf.minQty} onChange={e => setMf({ ...mf, minQty: e.target.value })} /></div></div><button>Save minimum</button></form>}
      <table style={{ marginTop: 12 }}><thead><tr><th>Area / location</th><th>Item</th><th className="n">On hand</th><th className="n">Minimum</th><th></th></tr></thead><tbody>
        {am.map(r => <tr key={r.location_id + r.item_id}><td>{r.location}</td><td>{r.item}</td><td className={`n ${r.low ? 'low' : ''}`}>{num(r.qty)} {r.base_unit}</td><td className="n">{num(r.min_qty)} {r.base_unit}</td><td>{r.low ? <span className="low">Below minimum</span> : 'OK'}</td></tr>)}
        {!am.length && <tr><td colSpan={5} style={{ color: '#667085' }}>No area minimums set.</td></tr>}</tbody></table></div>
  </>);
}
