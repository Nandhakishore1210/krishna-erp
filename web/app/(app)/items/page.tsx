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
  const pricing = can(me, 'prices.manage');
  const [ed, setEd] = useState<any>(null); const [pr, setPr] = useState<any>(null);
  const startEdit = (i: any) => { setErr(''); setMsg(''); setPr(null); setEd({ id: i.id, name: i.name, hsnCode: i.hsn_code ?? '', gstRate: String(i.gst_rate), shelfLifeDays: i.shelf_life_days ? String(i.shelf_life_days) : '', minStock: String(i.min_stock ?? 0), allowLoose: i.allow_loose, trackBatch: i.track_batch, isActive: i.is_active }); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  async function saveEdit(e: React.FormEvent) {
    e.preventDefault(); setErr(''); setMsg('');
    try {
      await api(`/items/${ed.id}`, { method: 'PATCH', body: { name: ed.name.trim(), hsnCode: ed.hsnCode || undefined, gstRate: Number(ed.gstRate), shelfLifeDays: ed.shelfLifeDays ? Number(ed.shelfLifeDays) : undefined, minStock: Number(ed.minStock), allowLoose: ed.allowLoose, trackBatch: ed.trackBatch, isActive: ed.isActive } });
      setMsg('Product updated'); setEd(null); load();
    } catch (x) { setErr(errText(x)); }
  }
  const startPrice = (p: any) => { setErr(''); setMsg(''); setEd(null); setPr({ packId: p.id, label: p.name, applies: 'ALL', price: p.prices?.ALL?.price ?? p.prices?.SHOP?.price ?? '', minPrice: p.prices?.ALL?.min_price ?? '' }); };
  async function savePrice(e: React.FormEvent) {
    e.preventDefault(); setErr(''); setMsg('');
    try {
      await api(`/packs/${pr.packId}/prices`, { method: 'POST', body: { price: String(pr.price), minPrice: pr.minPrice !== '' ? String(pr.minPrice) : undefined, customerType: pr.applies === 'ALL' ? null : pr.applies } });
      setMsg(`New price saved for ${pr.label}. Older bills keep the price they were sold at.`); setPr(null); load();
    } catch (x) { setErr(errText(x)); }
  }
  async function renamePack(p: any) {
    const name = window.prompt('New pack name', p.name); if (!name || name.trim() === p.name) return;
    try { await api(`/packs/${p.id}`, { method: 'PATCH', body: { name: name.trim() } }); load(); } catch (x) { setErr(errText(x)); }
  }
  const priceChips = (p: any) => { const pp = p.prices ?? {}; const keys = Object.keys(pp); if (!keys.length) return <span className="low">no price</span>;
    return keys.map(k => <span key={k} style={{ marginRight: 8 }}>{k === 'ALL' ? '' : `${k === 'SHOP' ? 'Shop' : 'Individual'}: `}<b>{inr(pp[k].price)}</b>{pp[k].min_price ? <span style={{ color: '#667085' }}> (min {inr(pp[k].min_price)})</span> : ''}</span>); };
  return (<>
    <h2>Products</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    {edit && ed && <form className="card" onSubmit={saveEdit} style={{ borderColor: '#2b3a8c' }}><h3 style={{ marginTop: 0 }}>Edit product</h3><div className="row">
      <div><label>Name</label><input value={ed.name} onChange={e => setEd({ ...ed, name: e.target.value })} required /></div>
      <div><label>HSN code</label><input value={ed.hsnCode} onChange={e => setEd({ ...ed, hsnCode: e.target.value })} /></div>
      <div><label>GST %</label><input type="number" min="0" max="100" step="0.01" value={ed.gstRate} onChange={e => setEd({ ...ed, gstRate: e.target.value })} /></div>
      <div><label>Shelf life (days)</label><input type="number" min="1" value={ed.shelfLifeDays} onChange={e => setEd({ ...ed, shelfLifeDays: e.target.value })} /></div>
      <div><label>Minimum stock</label><input type="number" min="0" step="0.001" value={ed.minStock} onChange={e => setEd({ ...ed, minStock: e.target.value })} /></div></div>
      <label style={{ display: 'inline-flex', gap: 6, marginRight: 16 }}><input style={{ width: 'auto' }} type="checkbox" checked={ed.allowLoose} onChange={e => setEd({ ...ed, allowLoose: e.target.checked })} />Sold loose</label>
      <label style={{ display: 'inline-flex', gap: 6, marginRight: 16 }}><input style={{ width: 'auto' }} type="checkbox" checked={ed.trackBatch} onChange={e => setEd({ ...ed, trackBatch: e.target.checked })} />Track batch &amp; expiry</label>
      <label style={{ display: 'inline-flex', gap: 6 }}><input style={{ width: 'auto' }} type="checkbox" checked={ed.isActive} onChange={e => setEd({ ...ed, isActive: e.target.checked })} />Active (untick to hide it from billing)</label>
      <div style={{ marginTop: 12, display: 'flex', gap: 8 }}><button>Save changes</button><button type="button" className="ghost" onClick={() => setEd(null)}>Cancel</button></div></form>}
    {pricing && pr && <form className="card" onSubmit={savePrice} style={{ borderColor: '#2b3a8c' }}><h3 style={{ marginTop: 0 }}>Change price · {pr.label}</h3><div className="row">
      <div><label>Applies to</label><select value={pr.applies} onChange={e => setPr({ ...pr, applies: e.target.value })}><option value="ALL">Everyone</option><option value="SHOP">Shops only</option><option value="INDIVIDUAL">Individuals only</option></select></div>
      <div><label>New price ₹</label><input inputMode="decimal" value={pr.price} onChange={e => setPr({ ...pr, price: e.target.value })} required /></div>
      <div><label>Lowest allowed price ₹ (optional)</label><input inputMode="decimal" value={pr.minPrice} onChange={e => setPr({ ...pr, minPrice: e.target.value })} /></div></div>
      <p style={{ color: '#667085' }}>The price starts today. The old price stays in history, and bills already made are not changed. Billing below the lowest price needs the admin's approval.</p>
      <div style={{ display: 'flex', gap: 8 }}><button>Save price</button><button type="button" className="ghost" onClick={() => setPr(null)}>Cancel</button></div></form>}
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
      {items.map(i => <tr key={i.id}><td>{i.name} <span className="pill">{i.kind.toLowerCase()}</span>{!i.is_active && <span className="pill"> inactive</span>}{edit && <div><button type="button" className="ghost" onClick={() => startEdit(i)}>Edit</button></div>}</td><td>{i.base_unit}</td><td>{i.gst_rate}%</td>
        <td>{i.packs.map((p: any) => <div key={p.id} style={{ marginBottom: 4 }}>{p.name} <span style={{ color: '#667085' }}>({p.conversion_qty} {i.base_unit})</span>{i.kind === 'FINISHED' && <> · {priceChips(p)}</>}
          {pricing && i.kind === 'FINISHED' && <button type="button" className="ghost" style={{ marginLeft: 6 }} onClick={() => startPrice(p)}>Change price</button>}
          {edit && <button type="button" className="ghost" style={{ marginLeft: 4 }} onClick={() => renamePack(p)}>Rename</button>}</div>)}
          {edit && <div style={{ display: 'flex', gap: 4, marginTop: 6 }}>
            <input placeholder="Pack name" value={pk[i.id]?.name ?? ''} onChange={e => setPk({ ...pk, [i.id]: { ...(pk[i.id] ?? { qty: '', price: '' }), name: e.target.value } })} />
            <input placeholder={`Qty (${i.base_unit})`} value={pk[i.id]?.qty ?? ''} onChange={e => setPk({ ...pk, [i.id]: { ...(pk[i.id] ?? { name: '', price: '' }), qty: e.target.value } })} />
            <input placeholder="Price ₹" value={pk[i.id]?.price ?? ''} onChange={e => setPk({ ...pk, [i.id]: { ...(pk[i.id] ?? { name: '', qty: '' }), price: e.target.value } })} />
            <button type="button" className="ghost" onClick={() => addPack(i.id, false)}>+ Pack</button>
            {i.allow_loose && <button type="button" className="ghost" onClick={() => addPack(i.id, true)}>+ Loose</button>}</div>}</td>
        {margins && <td className="n">{inr(i.avg_cost)}</td>}</tr>)}</tbody></table></div>
  </>);
}
