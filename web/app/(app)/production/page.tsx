'use client';
import { useEffect, useState } from 'react';
import { api, errText, inr, num } from '@/lib/api';

export default function Production() {
  const [recipes, setRecipes] = useState<any[]>([]); const [items, setItems] = useState<any[]>([]); const [locs, setLocs] = useState<any[]>([]); const [batches, setBatches] = useState<any[]>([]);
  const [err, setErr] = useState(''); const [msg, setMsg] = useState(''); const [detail, setDetail] = useState<any>(null);
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const [p, setP] = useState({ recipeId: '', locationId: '', productionDate: today, scale: '1', overheadCost: '0' });
  const [out, setOut] = useState<{ packId: string; packs: string }[]>([{ packId: '', packs: '' }]);
  const [actual, setActual] = useState<Record<string, string>>({});
  const [r, setR] = useState({ outputItemId: '', name: '', outputQty: '', notes: '' });
  const [rl, setRl] = useState<{ itemId: string; qty: string }[]>([{ itemId: '', qty: '' }]);
  const [rp, setRp] = useState<{ packId: string; itemId: string; qtyPerPack: string }[]>([]);
  const load = () => { api('/recipes').then(setRecipes).catch(e => setErr(errText(e))); api('/production').then(setBatches).catch(() => undefined); };
  useEffect(() => { load(); api('/items').then(setItems); api('/locations').then(setLocs); }, []);
  const rec = recipes.find(x => x.id === p.recipeId); const outItem = items.find(i => i.id === rec?.output_item_id);
  const run = async (fn: () => Promise<unknown>) => { setErr(''); setMsg(''); try { await fn(); } catch (x) { setErr(errText(x)); } };

  const produce = (e: React.FormEvent) => { e.preventDefault(); run(async () => {
    const ov = Object.entries(actual).filter(([, v]) => v !== '').map(([itemId, qty]) => ({ itemId, qty }));
    const res = await api('/production', { method: 'POST', body: { clientTxnId: crypto.randomUUID(), ...p, output: out.filter(o => o.packId && o.packs), actual: ov } });
    setMsg(`${res.batchNo} posted: ${num(res.actualOutput)} made, wastage ${num(res.wastage)}, cost ${inr(res.totalCost)} (${inr(res.unitCost)} per unit)`); setOut([{ packId: '', packs: '' }]); setActual({}); load(); }); };
  const makeRecipe = (e: React.FormEvent) => { e.preventDefault(); run(async () => {
    await api('/recipes', { method: 'POST', body: { ...r, notes: r.notes || undefined, lines: rl.filter(l => l.itemId && l.qty), packaging: rp.filter(x => x.packId && x.itemId && x.qtyPerPack) } });
    setMsg('Recipe saved (a new version if one existed)'); setR({ outputItemId: '', name: '', outputQty: '', notes: '' }); setRl([{ itemId: '', qty: '' }]); setRp([]); load(); }); };
  const open = (id: string) => run(async () => setDetail(await api(`/production/${id}`)));
  const cancel = (id: string) => { const reason = window.prompt('Reason for cancelling this batch?'); if (reason) run(async () => { await api(`/production/${id}/cancel`, { method: 'POST', body: { reason } }); setDetail(null); load(); }); };
  const stdFor = (itemId: string) => { const l = rec?.lines?.find((x: any) => x.itemId === itemId); return l ? (Number(l.qty) * Number(p.scale || 0)).toFixed(3) : ''; };

  return (<>
    <h2>Production</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    <form className="card" onSubmit={produce}><h3 style={{ marginTop: 0 }}>Post a production batch</h3><div className="row">
      <div><label>Recipe</label><select value={p.recipeId} onChange={e => { setP({ ...p, recipeId: e.target.value }); setOut([{ packId: '', packs: '' }]); setActual({}); }} required><option value="">Select…</option>{recipes.map(x => <option key={x.id} value={x.id}>{x.name} (v{x.version})</option>)}</select></div>
      <div><label>Made at</label><select value={p.locationId} onChange={e => setP({ ...p, locationId: e.target.value })} required><option value="">Select…</option>{locs.filter(l => ['FACTORY', 'WAREHOUSE'].includes(l.type)).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>
      <div><label>Date</label><input type="date" value={p.productionDate} onChange={e => setP({ ...p, productionDate: e.target.value })} required /></div>
      <div><label>Recipe batches (e.g. 0.5, 1, 2)</label><input inputMode="decimal" value={p.scale} onChange={e => setP({ ...p, scale: e.target.value })} required /></div>
      <div><label>Overhead ₹</label><input inputMode="decimal" value={p.overheadCost} onChange={e => setP({ ...p, overheadCost: e.target.value })} /></div></div>
      {rec && <>
        <p style={{ color: '#667085' }}>Planned output: <b>{(Number(rec.output_qty) * Number(p.scale || 0)).toFixed(3)} {rec.base_unit}</b>. Ingredients are deducted by the recipe; enter an amount below only if you used something different.</p>
        <label>What came out</label>{out.map((o, i) => <div className="row" key={i}>
          <div><select value={o.packId} onChange={e => setOut(out.map((x, j) => j === i ? { ...x, packId: e.target.value } : x))}><option value="">Pack…</option>{(outItem?.packs ?? []).map((k: any) => <option key={k.id} value={k.id}>{k.name}</option>)}</select></div>
          <div><input inputMode="decimal" placeholder="How many" value={o.packs} onChange={e => setOut(out.map((x, j) => j === i ? { ...x, packs: e.target.value } : x))} /></div></div>)}
        <button type="button" className="ghost" onClick={() => setOut([...out, { packId: '', packs: '' }])}>+ pack</button>
        <details style={{ margin: '12px 0' }}><summary>Used something different from the recipe?</summary><div className="row">
          {rec.lines.map((l: any) => <div key={l.itemId}><label>{l.item} (recipe {stdFor(l.itemId)} {l.unit})</label><input inputMode="decimal" placeholder="actual" value={actual[l.itemId] ?? ''} onChange={e => setActual({ ...actual, [l.itemId]: e.target.value })} /></div>)}</div></details>
        <button>Post batch</button></>}
    </form>

    <div className="card"><h3 style={{ marginTop: 0 }}>Recent batches</h3><table><thead><tr><th>Batch</th><th>Date</th><th>Product</th><th className="n">Planned</th><th className="n">Made</th><th className="n">Wastage</th><th className="n">Cost / unit</th><th>Expiry</th><th>Status</th><th></th></tr></thead><tbody>
      {batches.map(b => <tr key={b.id}><td>{b.batch_no}</td><td>{b.production_date}</td><td>{b.item}</td><td className="n">{num(b.planned_output)}</td><td className="n">{num(b.actual_output)} {b.base_unit}</td><td className="n">{num(b.wastage_qty)}</td><td className="n">{inr(b.unit_cost)}</td><td>{b.expiry_date ?? '—'}</td>
        <td><span className="pill">{b.status.toLowerCase()}</span></td><td><button className="ghost" onClick={() => open(b.id)}>Open</button></td></tr>)}
      {!batches.length && <tr><td colSpan={10} style={{ color: '#667085' }}>No batches yet.</td></tr>}</tbody></table></div>
    {detail && <div className="card"><h3 style={{ marginTop: 0 }}>{detail.batch_no} · {detail.item} <span className="pill">{detail.status.toLowerCase()}</span></h3>
      <div>Materials {inr(detail.material_cost)} · Packaging {inr(detail.packaging_cost)} · Overhead {inr(detail.overhead_cost)} = <b>{inr(detail.total_cost)}</b> ({inr(detail.unit_cost)} per unit)</div>
      <table style={{ marginTop: 8 }}><thead><tr><th>Used</th><th>Type</th><th className="n">Standard</th><th className="n">Actual</th><th className="n">Variance</th></tr></thead><tbody>
        {detail.consumption.map((c: any, i: number) => <tr key={i}><td>{c.item}</td><td>{c.kind.toLowerCase()}</td><td className="n">{num(c.standard)}</td><td className="n">{num(c.actual)} {c.base_unit}</td>
          <td className={`n ${Math.abs(Number(c.variance_pct ?? 0)) > 2 ? 'low' : ''}`}>{num(c.variance)}{c.variance_pct != null && ` (${c.variance_pct}%)`}</td></tr>)}</tbody></table>
      <p style={{ color: '#667085' }}>Variance above 2% is highlighted.</p>
      {detail.status === 'POSTED' && <button className="ghost" onClick={() => cancel(detail.id)}>Cancel batch</button>}{' '}<button className="ghost" onClick={() => setDetail(null)}>Close</button></div>}

    <form className="card" onSubmit={makeRecipe}><h3 style={{ marginTop: 0 }}>New recipe <span style={{ color: '#667085', fontSize: 13 }}>(saving again for the same product creates a new version)</span></h3><div className="row">
      <div><label>Finished product</label><select value={r.outputItemId} onChange={e => { setR({ ...r, outputItemId: e.target.value }); setRp([]); }} required><option value="">Select…</option>{items.filter(i => i.kind === 'FINISHED').map(i => <option key={i.id} value={i.id}>{i.name}</option>)}</select></div>
      <div><label>Recipe name</label><input value={r.name} onChange={e => setR({ ...r, name: e.target.value })} required /></div>
      <div><label>Output per recipe batch</label><input inputMode="decimal" value={r.outputQty} onChange={e => setR({ ...r, outputQty: e.target.value })} required /></div></div>
      <label>Ingredients (for one recipe batch)</label>{rl.map((l, i) => <div className="row" key={i}>
        <div><select value={l.itemId} onChange={e => setRl(rl.map((x, j) => j === i ? { ...x, itemId: e.target.value } : x))}><option value="">Ingredient…</option>{items.filter(x => x.kind === 'RAW').map(x => <option key={x.id} value={x.id}>{x.name} ({x.base_unit})</option>)}</select></div>
        <div><input inputMode="decimal" placeholder="Quantity" value={l.qty} onChange={e => setRl(rl.map((x, j) => j === i ? { ...x, qty: e.target.value } : x))} /></div></div>)}
      <button type="button" className="ghost" onClick={() => setRl([...rl, { itemId: '', qty: '' }])}>+ ingredient</button>
      <label style={{ marginTop: 12 }}>Packaging used per finished pack</label>{rp.map((l, i) => <div className="row" key={i}>
        <div><select value={l.packId} onChange={e => setRp(rp.map((x, j) => j === i ? { ...x, packId: e.target.value } : x))}><option value="">Pack…</option>{(items.find(x => x.id === r.outputItemId)?.packs ?? []).map((k: any) => <option key={k.id} value={k.id}>{k.name}</option>)}</select></div>
        <div><select value={l.itemId} onChange={e => setRp(rp.map((x, j) => j === i ? { ...x, itemId: e.target.value } : x))}><option value="">Packaging item…</option>{items.filter(x => x.kind === 'PACKAGING').map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div><input inputMode="decimal" placeholder="Per pack" value={l.qtyPerPack} onChange={e => setRp(rp.map((x, j) => j === i ? { ...x, qtyPerPack: e.target.value } : x))} /></div></div>)}
      <button type="button" className="ghost" onClick={() => setRp([...rp, { packId: '', itemId: '', qtyPerPack: '' }])} disabled={!r.outputItemId}>+ packaging</button>
      <div style={{ height: 12 }} /><button>Save recipe</button></form>
    <div className="card"><h3 style={{ marginTop: 0 }}>Active recipes</h3><table><thead><tr><th>Recipe</th><th>Makes</th><th>Ingredients</th></tr></thead><tbody>
      {recipes.map(x => <tr key={x.id}><td>{x.name} (v{x.version})</td><td>{num(x.output_qty)} {x.base_unit} of {x.output_item}</td><td>{x.lines.map((l: any) => `${l.item} ${num(l.qty)}`).join(', ')}</td></tr>)}</tbody></table></div>
  </>);
}
