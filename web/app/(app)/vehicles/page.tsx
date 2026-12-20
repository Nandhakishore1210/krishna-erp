'use client';
import { useEffect, useState } from 'react';
import { api, errText } from '@/lib/api';
import { can, useMe } from '@/lib/me';

interface V { id: string; reg_no: string; vehicle_type: string | null; description: string | null; is_active: boolean }

export default function Vehicles() {
  const me = useMe(); const edit = can(me, 'masters.manage');
  const [rows, setRows] = useState<V[]>([]); const [types, setTypes] = useState<string[]>([]);
  const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const [f, setF] = useState({ regNo: '', vehicleType: '', description: '' });
  const load = () => api<V[]>('/vehicles').then(setRows).catch(e => setErr(errText(e)));
  useEffect(() => { load(); api<string[]>('/vehicle-types').then(t => { setTypes(t); setF(x => ({ ...x, vehicleType: t[0] ?? '' })); }).catch(() => undefined); }, []);
  async function add(e: React.FormEvent) { e.preventDefault(); setErr(''); setMsg('');
    try { await api('/vehicles', { method: 'POST', body: { ...f, description: f.description || undefined } }); setMsg(`${f.regNo.toUpperCase()} added`); setF({ ...f, regNo: '', description: '' }); load(); } catch (x) { setErr(errText(x)); } }
  return (<>
    <h2>Vehicles</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg" role="status">{msg}</div>}
    {edit && <form className="card" onSubmit={add}><h3 style={{ marginTop: 0 }}>New vehicle</h3><div className="row">
      <div><label>Registration no.</label><input value={f.regNo} onChange={e => setF({ ...f, regNo: e.target.value })} placeholder="TN01AB1234" required /></div>
      <div><label>Vehicle type</label><select value={f.vehicleType} onChange={e => setF({ ...f, vehicleType: e.target.value })} required>{types.map(t => <option key={t} value={t}>{t}</option>)}</select></div>
      <div><label>Note (optional)</label><input value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></div></div>
      <button>Add vehicle</button></form>}
    <div className="card"><table><thead><tr><th>Registration</th><th>Type</th><th>Note</th><th>Status</th></tr></thead><tbody>
      {rows.map(v => <tr key={v.id}><td>{v.reg_no}</td><td>{v.vehicle_type ?? '—'}</td><td>{v.description ?? ''}</td><td>{v.is_active ? 'Active' : <span className="low">Inactive</span>}</td></tr>)}
      {!rows.length && <tr><td colSpan={4}>No vehicles yet.</td></tr>}</tbody></table></div>
  </>);
}
