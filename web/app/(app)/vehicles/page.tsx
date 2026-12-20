'use client';
import { useEffect, useState } from 'react';
import { api, errText, inr } from '@/lib/api';
import { can, useMe } from '@/lib/me';

interface V { id: string; reg_no: string; vehicle_type: string | null; description: string | null; is_active: boolean }
interface Cat { id: string; name: string; is_active: boolean }

const today = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
// What the vehicle cost is called here, and the expense category it is booked under.
const KINDS: [string, string][] = [['Petrol / fuel', 'Fuel'], ['Service / repair', 'Vehicle maintenance']];

export default function Vehicles() {
  const me = useMe(); const edit = can(me, 'masters.manage'); const spend = can(me, 'expenses.manage');
  const [rows, setRows] = useState<V[]>([]); const [types, setTypes] = useState<string[]>([]); const [cats, setCats] = useState<Cat[]>([]);
  const [err, setErr] = useState(''); const [msg, setMsg] = useState(''); const [showOld, setShowOld] = useState(false);
  const [f, setF] = useState({ regNo: '', vehicleType: '', description: '' });
  const [ed, setEd] = useState<{ id: string; regNo: string; vehicleType: string; description: string } | null>(null);
  const monthStart = today().slice(0, 8) + '01';
  const [from, setFrom] = useState(monthStart); const [to, setTo] = useState(today());
  const [x, setX] = useState({ vehicleId: '', kind: KINDS[0][0], expenseDate: today(), amount: '', mode: 'CASH', note: '' }); const [txn, setTxn] = useState(() => crypto.randomUUID());
  const [costs, setCosts] = useState<{ rows: any[]; total: string }>({ rows: [], total: '0' });

  const load = () => api<V[]>('/vehicles').then(setRows).catch(e => setErr(errText(e)));
  const loadCosts = () => spend ? api(`/expenses?from=${from}&to=${to}`).then(d => setCosts({ rows: d.rows.filter((r: any) => r.vehicle), total: '' })).catch(() => undefined) : undefined;
  useEffect(() => { load(); api<string[]>('/vehicle-types').then(t => { setTypes(t); setF(v => ({ ...v, vehicleType: t[0] ?? '' })); }).catch(() => undefined);
    if (spend) api<Cat[]>('/expense-categories').then(setCats).catch(() => undefined); /* eslint-disable-next-line */ }, []);
  useEffect(() => { loadCosts(); /* eslint-disable-next-line */ }, [from, to]);
  const run = async (fn: () => Promise<unknown>, ok?: string) => { setErr(''); setMsg(''); try { await fn(); if (ok) setMsg(ok); await load(); } catch (e) { setErr(errText(e)); } };

  const add = (e: React.FormEvent) => { e.preventDefault(); run(async () => { await api('/vehicles', { method: 'POST', body: { ...f, description: f.description || undefined } }); setF({ ...f, regNo: '', description: '' }); }, `${f.regNo.toUpperCase()} added`); };
  const save = (e: React.FormEvent) => { e.preventDefault(); if (!ed) return; run(async () => { await api(`/vehicles/${ed.id}`, { method: 'PATCH', body: { regNo: ed.regNo, vehicleType: ed.vehicleType, description: ed.description || null } }); setEd(null); }, 'Vehicle updated'); };
  const toggle = (v: V) => { if (v.is_active && !window.confirm(`Remove ${v.reg_no}? It will no longer be offered for trips. Its past trips and expenses are kept.`)) return;
    run(() => api(`/vehicles/${v.id}`, { method: 'PATCH', body: { isActive: !v.is_active } }), v.is_active ? `${v.reg_no} removed` : `${v.reg_no} restored`); };

  const catId = (kind: string) => cats.find(c => c.is_active && c.name === KINDS.find(k => k[0] === kind)?.[1])?.id;
  const addCost = (e: React.FormEvent) => { e.preventDefault(); const categoryId = catId(x.kind);
    if (!categoryId) { setErr(`The expense category "${KINDS.find(k => k[0] === x.kind)![1]}" is missing or switched off. Add it under Expenses first.`); return; }
    run(async () => { await api('/expenses', { method: 'POST', body: { clientTxnId: txn, vehicleId: x.vehicleId, categoryId, expenseDate: x.expenseDate, amount: x.amount, mode: x.mode, note: x.note || undefined } });
      setX({ ...x, amount: '', note: '' }); setTxn(crypto.randomUUID()); await loadCosts(); }, 'Vehicle expense recorded'); };

  const active = rows.filter(v => v.is_active); const shown = showOld ? rows : active;
  const byVehicle = new Map<string, number>(); costs.rows.filter(r => !r.voided_at && r.approval_status === 'APPROVED').forEach(r => byVehicle.set(r.vehicle, (byVehicle.get(r.vehicle) ?? 0) + Number(r.amount)));
  return (<>
    <h2>Vehicles</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg" role="status">{msg}</div>}
    {edit && <form className="card" onSubmit={add}><h3 style={{ marginTop: 0 }}>New vehicle</h3><div className="row">
      <div><label>Registration no.</label><input value={f.regNo} onChange={e => setF({ ...f, regNo: e.target.value })} placeholder="TN01AB1234" required /></div>
      <div><label>Vehicle type</label><select value={f.vehicleType} onChange={e => setF({ ...f, vehicleType: e.target.value })} required>{types.map(t => <option key={t} value={t}>{t}</option>)}</select></div>
      <div><label>Note (optional)</label><input value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></div></div>
      <button>Add vehicle</button></form>}
    {ed && <form className="card" onSubmit={save} style={{ borderColor: '#f79009' }}><h3 style={{ marginTop: 0 }}>Edit vehicle</h3><div className="row">
      <div><label>Registration no.</label><input value={ed.regNo} onChange={e => setEd({ ...ed, regNo: e.target.value })} required /></div>
      <div><label>Vehicle type</label><select value={ed.vehicleType} onChange={e => setEd({ ...ed, vehicleType: e.target.value })} required>{types.map(t => <option key={t} value={t}>{t}</option>)}</select></div>
      <div><label>Note</label><input value={ed.description} onChange={e => setEd({ ...ed, description: e.target.value })} /></div></div>
      <button>Save</button> <button type="button" className="ghost" onClick={() => setEd(null)}>Cancel</button></form>}
    <div className="card"><label style={{ float: 'right' }}><input type="checkbox" checked={showOld} onChange={e => setShowOld(e.target.checked)} /> Show removed</label>
      <table><thead><tr><th>Registration</th><th>Type</th><th>Note</th><th>Status</th><th></th></tr></thead><tbody>
        {shown.map(v => <tr key={v.id} style={v.is_active ? undefined : { opacity: 0.55 }}><td>{v.reg_no}</td><td>{v.vehicle_type ?? '—'}</td><td>{v.description ?? ''}</td><td>{v.is_active ? 'Active' : <span className="low">Removed</span>}</td>
          <td>{edit && <>{v.is_active && <button className="ghost" onClick={() => setEd({ id: v.id, regNo: v.reg_no, vehicleType: v.vehicle_type ?? types[0] ?? '', description: v.description ?? '' })}>Edit</button>}{' '}
            <button className="ghost" onClick={() => toggle(v)}>{v.is_active ? 'Remove' : 'Restore'}</button></>}</td></tr>)}
        {!shown.length && <tr><td colSpan={5}>No vehicles yet.</td></tr>}</tbody></table></div>
    {spend && <>
      <form className="card" onSubmit={addCost}><h3 style={{ marginTop: 0 }}>Vehicle expense (petrol, service)</h3><div className="row">
        <div><label>Vehicle</label><select required value={x.vehicleId} onChange={e => setX({ ...x, vehicleId: e.target.value })}><option value="">Select…</option>{active.map(v => <option key={v.id} value={v.id}>{v.reg_no}{v.vehicle_type ? ` — ${v.vehicle_type}` : ''}</option>)}</select></div>
        <div><label>What for</label><select value={x.kind} onChange={e => setX({ ...x, kind: e.target.value })}>{KINDS.map(k => <option key={k[0]}>{k[0]}</option>)}</select></div>
        <div><label>Date</label><input type="date" max={today()} value={x.expenseDate} onChange={e => setX({ ...x, expenseDate: e.target.value })} required /></div>
        <div><label>Amount ₹</label><input required inputMode="decimal" value={x.amount} onChange={e => setX({ ...x, amount: e.target.value })} /></div>
        <div><label>Paid by</label><select value={x.mode} onChange={e => setX({ ...x, mode: e.target.value })}><option>CASH</option><option>UPI</option><option>BANK</option></select></div>
        <div><label>Note</label><input maxLength={200} value={x.note} onChange={e => setX({ ...x, note: e.target.value })} placeholder="litres, workshop, odometer…" /></div></div>
        <button>Record expense</button></form>
      <div className="card"><h3 style={{ marginTop: 0 }}>Vehicle costs</h3><div className="row">
        <div><label>From</label><input type="date" value={from} onChange={e => setFrom(e.target.value)} /></div><div><label>To</label><input type="date" value={to} onChange={e => setTo(e.target.value)} /></div></div>
        <table><thead><tr><th>Date</th><th>Vehicle</th><th>Category</th><th>Note</th><th className="n">Amount</th></tr></thead><tbody>
          {costs.rows.map(r => <tr key={r.id} style={r.voided_at ? { opacity: 0.5, textDecoration: 'line-through' } : undefined}><td>{r.expense_date}</td><td>{r.vehicle}</td><td>{r.category}</td><td>{r.note ?? ''}{r.approval_status !== 'APPROVED' ? <span className="pill" style={{ marginLeft: 6 }}>{r.approval_status.toLowerCase()}</span> : null}</td><td className="n">{inr(r.amount)}</td></tr>)}
          {!costs.rows.length && <tr><td colSpan={5} style={{ color: '#667085' }}>No vehicle expenses in this period.</td></tr>}</tbody>
          {byVehicle.size > 0 && <tfoot>{[...byVehicle].map(([reg, t]) => <tr key={reg}><td colSpan={4}><b>{reg}</b> total</td><td className="n"><b>{inr(t)}</b></td></tr>)}</tfoot>}</table></div></>}
  </>);
}
