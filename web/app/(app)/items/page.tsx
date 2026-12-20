'use client';
import { useEffect, useState } from 'react';
import { api, errText, inr } from '@/lib/api';
import { can, useMe } from '@/lib/me';

export default function Items() {
  const me = useMe(); const edit = can(me, 'masters.manage'); const margins = can(me, 'reports.margins');
  const [items, setItems] = useState<any[]>([]); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const [f, setF] = useState({ name: '', kind: 'FINISHED', baseUnit: 'kg', gstRate: '0', allowLoose: false, shelfLifeDays: '', trackBatch: false, minStock: '0' });
  const [pk, setPk] = useState<Record<string, { name: string; qty: string; price: string }>>({});
  const load = () => api('/items').then(setItems).catch(e => setErr(errText(e)));
  useEffect(() => { load(); }, []);
  async function add(e: React.FormEvent) {
    e.preventDefault(); setErr(''); setMsg('');
    try { await api('/items', { method: 'POST', body: { name: f.name, kind: f.kind, baseUnit: f.baseUnit, gstRate: Number(f.gstRate), allowLoose: f.allowLoose, trackBatch: f.trackBatch, minStock: Number(f.minStock), shelfLifeDays: f.shelfLifeDays ? Number(f.shelfLifeDays) : undefined } }); setMsg('Item added'); setF({ ...f, name: '' }); load(); }
    catch (x) { setErr(errText(x)); }
  }
  async function addPack(itemId: string, loose: boolean) {
    const p = pk[itemId]; if (!p?.name) return; setErr('');
    try {
      const pack = await api(`/items/${itemId}/packs`, { method: 'POST', body: { name: p.name, conversionQty: loose ? '1' : p.qty || '1', isLoose: loose } });
      if (p.price) await api(`/packs/${pack.id}/prices`, { method: 'POST', body: { price: p.price } });
      setPk({ ...pk, [itemId]: { name: '', qty: '', price: '' } }); load();
    } catch (x) { setErr(errText(x)); }
  }
  return (<>
    <h2>Products</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    {edit && <form className="card" onSubmit={add}><h3 style={{ marginTop: 0 }}>New item</h3>
      <div className="row">
        <div><label>Name</label><input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} required /></div>
        <div><label>Type</label><select value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })}><option value="FINISHED">Finished good</option><option value="RAW">Raw material</option><option value="PACKAGING">Packaging</option></select></div>
        <div><label>Base unit</label><select value={f.baseUnit} onChange={e => setF({ ...f, baseUnit: e.target.value })}><option>kg</option><option value="l">litre</option><option value="pcs">pieces</option></select></div>
        <div><label>GST %</label><input type="number" min="0" max="100" step="0.01" value={f.gstRate} onChange={e => setF({ ...f, gstRate: e.target.value })} /></div>
        <div><label>Shelf life (days)</label><input type="number" min="1" value={f.shelfLifeDays} onChange={e => setF({ ...f, shelfLifeDays: e.target.value })} /></div>
        <div><label>Minimum stock</label><input type="number" min="0" step="0.001" value={f.minStock} onChange={e => setF({ ...f, minStock: e.target.value })} /></div>
      </div>
      <label style={{ display: 'inline-flex', gap: 6, marginRight: 16 }}><input style={{ width: 'auto' }} type="checkbox" checked={f.allowLoose} onChange={e => setF({ ...f, allowLoose: e.target.checked })} />Sold loose</label>
      <label style={{ display: 'inline-flex', gap: 6 }}><input style={{ width: 'auto' }} type="checkbox" checked={f.trackBatch} onChange={e => setF({ ...f, trackBatch: e.target.checked })} />Track batch &amp; expiry</label>
      <div style={{ marginTop: 12 }}><button>Add item</button></div></form>}
    <div className="card"><table><thead><tr><th>Item</th><th>Unit</th><th>GST</th><th>Packs</th>{margins && <th className="n">Avg cost</th>}</tr></thead><tbody>
      {items.map(i => <tr key={i.id}><td>{i.name} <span className="pill">{i.kind.toLowerCase()}</span>{!i.is_active && <span className="pill"> inactive</span>}</td><td>{i.base_unit}</td><td>{i.gst_rate}%</td>
        <td>{i.packs.map((p: any) => <div key={p.id}>{p.name} <span style={{ color: '#667085' }}>({p.conversion_qty} {i.base_unit})</span></div>)}
          {edit && <div style={{ display: 'flex', gap: 4, marginTop: 6 }}>
            <input placeholder="Pack name" value={pk[i.id]?.name ?? ''} onChange={e => setPk({ ...pk, [i.id]: { ...(pk[i.id] ?? { qty: '', price: '' }), name: e.target.value } })} />
            <input placeholder={`Qty (${i.base_unit})`} value={pk[i.id]?.qty ?? ''} onChange={e => setPk({ ...pk, [i.id]: { ...(pk[i.id] ?? { name: '', price: '' }), qty: e.target.value } })} />
            <input placeholder="Price ₹" value={pk[i.id]?.price ?? ''} onChange={e => setPk({ ...pk, [i.id]: { ...(pk[i.id] ?? { name: '', qty: '' }), price: e.target.value } })} />
            <button type="button" className="ghost" onClick={() => addPack(i.id, false)}>+ Pack</button>
            {i.allow_loose && <button type="button" className="ghost" onClick={() => addPack(i.id, true)}>+ Loose</button>}</div>}</td>
        {margins && <td className="n">{inr(i.avg_cost)}</td>}</tr>)}</tbody></table></div>
  </>);
}
