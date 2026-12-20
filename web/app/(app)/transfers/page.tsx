'use client';
import { useEffect, useState } from 'react';
import { api, errText, num } from '@/lib/api';
import { can, useMe } from '@/lib/me';

export default function Transfers() {
  const me = useMe(); const edit = can(me, 'stock.transfer');
  const [list, setList] = useState<any[]>([]); const [items, setItems] = useState<any[]>([]); const [locs, setLocs] = useState<any[]>([]); const [stock, setStock] = useState<any[]>([]);
  const [err, setErr] = useState(''); const [msg, setMsg] = useState(''); const [busy, setBusy] = useState(false);
  const [h, setH] = useState({ from: '', to: '' }); const [l, setL] = useState({ itemId: '', batchId: '', qty: '' }); const [lines, setLines] = useState<any[]>([]);
  const [recv, setRecv] = useState<Record<string, string>>({});
  const load = () => Promise.all([api('/stock/transfers'), api('/stock/on-hand')]).then(([t, s]) => { setList(t); setStock(s); }).catch(e => setErr(errText(e)));
  useEffect(() => { load(); Promise.all([api('/items'), api('/locations')]).then(([i, x]) => { setItems(i); setLocs(x); }); }, []);
  const avail = stock.filter(s => s.location_id === h.from);
  const batches = avail.filter(s => s.item_id === l.itemId && s.batch_id);
  const addLine = () => { const it = items.find(i => i.id === l.itemId); if (!it || !l.qty) return; if (it.track_batch && !l.batchId) { setErr('Choose a batch for this item'); return; } setErr(''); setLines([...lines, { ...l, name: it.name, unit: it.base_unit }]); setL({ itemId: '', batchId: '', qty: '' }); };
  async function dispatch() {
    setBusy(true); setErr(''); setMsg('');
    try { const r = await api('/stock/transfers', { method: 'POST', body: { fromLocationId: h.from, toLocationId: h.to, lines: lines.map(x => ({ itemId: x.itemId, batchId: x.batchId || undefined, qty: x.qty })) } }); setMsg(`${r.transferNo} dispatched`); setLines([]); load(); }
    catch (x) { setErr(errText(x)); } finally { setBusy(false); }
  }
  async function receive(t: any) {
    setErr(''); setMsg('');
    try { await api(`/stock/transfers/${t.id}/receive`, { method: 'POST', body: { lines: t.lines.map((x: any) => ({ lineId: x.id, qtyReceived: recv[x.id] ?? x.qty_sent })) } }); setMsg(`${t.transfer_no} received`); load(); } catch (x) { setErr(errText(x)); }
  }
  async function cancel(t: any) { try { await api(`/stock/transfers/${t.id}/cancel`, { method: 'POST', body: {} }); load(); } catch (x) { setErr(errText(x)); } }
  return (<>
    <h2>Stock transfers</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    {edit && <div className="card"><h3 style={{ marginTop: 0 }}>New transfer</h3>
      <div className="row">
        <div><label>From</label><select value={h.from} onChange={e => { setH({ ...h, from: e.target.value }); setLines([]); }}><option value="">Select…</option>{locs.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div><label>To</label><select value={h.to} onChange={e => setH({ ...h, to: e.target.value })}><option value="">Select…</option>{locs.filter(x => x.id !== h.from).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div></div>
      <div className="row">
        <div><label>Item (available at source)</label><select value={l.itemId} onChange={e => setL({ itemId: e.target.value, batchId: '', qty: '' })}><option value="">Select…</option>{[...new Map(avail.map(s => [s.item_id, s.item])).entries()].map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></div>
        {batches.length > 0 && <div><label>Batch (oldest expiry first)</label><select value={l.batchId} onChange={e => setL({ ...l, batchId: e.target.value })}><option value="">Select…</option>{batches.map(b => <option key={b.batch_id} value={b.batch_id}>{b.batch_no} · exp {b.expiry_date?.slice(0, 10) ?? '—'} · {num(b.qty)}</option>)}</select></div>}
        <div><label>Quantity</label><input inputMode="decimal" value={l.qty} onChange={e => setL({ ...l, qty: e.target.value })} /></div>
        <div><button type="button" className="ghost" onClick={addLine}>Add line</button></div></div>
      {lines.length > 0 && <table style={{ marginBottom: 12 }}><tbody>{lines.map((x, i) => <tr key={i}><td>{x.name}</td><td className="n">{x.qty} {x.unit}</td><td><button type="button" className="ghost" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button></td></tr>)}</tbody></table>}
      <button disabled={busy || !h.from || !h.to || !lines.length} onClick={dispatch}>{busy ? 'Dispatching…' : 'Dispatch'}</button></div>}
    <div className="card"><table><thead><tr><th>No.</th><th>Route</th><th>Lines</th><th>Status</th><th></th></tr></thead><tbody>
      {list.map(t => <tr key={t.id}><td>{t.transfer_no}</td><td>{t.from_name} → {t.to_name}</td>
        <td>{t.lines?.map((x: any) => <div key={x.id}>{x.item}: {num(x.qty_sent)}{t.status === 'DISPATCHED' && edit
          ? <> → recv <input style={{ width: 80 }} inputMode="decimal" value={recv[x.id] ?? x.qty_sent} onChange={e => setRecv({ ...recv, [x.id]: e.target.value })} /></>
          : x.qty_received != null ? ` → received ${num(x.qty_received)}` : ''}</div>)}</td>
        <td><span className="pill">{t.status.toLowerCase()}</span></td>
        <td>{t.status === 'DISPATCHED' && edit && <><button onClick={() => receive(t)}>Receive</button>{' '}<button className="ghost" onClick={() => cancel(t)}>Cancel</button></>}</td></tr>)}</tbody></table></div>
  </>);
}
