'use client';
import { useEffect, useState } from 'react';
import { api, errText } from '@/lib/api';
import { useMe } from '@/lib/me';

interface D { id: string; from_user_id: string; from_name: string; to_user_id: string; to_name: string; start_date: string; end_date: string; note: string | null; status: string }

export default function Cover() {
  const me = useMe(); const admin = me.role === 'ADMIN';
  const [rows, setRows] = useState<D[]>([]); const [mgrs, setMgrs] = useState<{ id: string; name: string }[]>([]);
  const [err, setErr] = useState(''); const [act, setAct] = useState<any>(null);
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);   // IST date, as the server uses
  const [f, setF] = useState({ fromUserId: '', toUserId: '', startDate: today, endDate: today, note: '' });
  const load = () => api<D[]>('/delegations').then(setRows).catch(e => setErr(errText(e)));
  useEffect(() => { load(); api<any[]>('/delegations/managers').then(setMgrs).catch(() => undefined); /* eslint-disable-next-line */ }, []);
  async function add(e: React.FormEvent) {
    e.preventDefault(); setErr('');
    try { await api('/delegations', { method: 'POST', body: { fromUserId: admin && f.fromUserId ? f.fromUserId : undefined, toUserId: f.toUserId, startDate: f.startDate, endDate: f.endDate, note: f.note || undefined } }); await load(); }
    catch (x) { setErr(errText(x)); }
  }
  const revoke = async (id: string) => { if (!window.confirm('End this cover now?')) return; try { await api(`/delegations/${id}/revoke`, { method: 'POST' }); load(); } catch (x) { setErr(errText(x)); } };
  const show = async (id: string) => { try { setAct(await api(`/delegations/${id}/activity`)); } catch (x) { setErr(errText(x)); } };
  const others = mgrs.filter(m => m.id !== (admin ? f.fromUserId : me.id));
  return (<>
    <h2>Absence cover</h2>
    <p style={{ color: '#667085' }}>Mark the days a manager is away and who covers. The cover gets that manager&apos;s permissions on those dates only, and everything done is recorded as noted by the cover on the absent manager&apos;s behalf.</p>
    {err && <div className="err" role="alert">{err}</div>}
    <form className="card" onSubmit={add}><div className="row">
      {admin && <div><label>Absent manager</label><select value={f.fromUserId} onChange={e => setF({ ...f, fromUserId: e.target.value })} required><option value="">Select…</option>{mgrs.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></div>}
      <div><label>Covered by</label><select value={f.toUserId} onChange={e => setF({ ...f, toUserId: e.target.value })} required><option value="">Select…</option>{others.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></div>
      <div><label>From</label><input type="date" value={f.startDate} min={admin ? undefined : today} onChange={e => setF({ ...f, startDate: e.target.value })} required /></div>
      <div><label>To (inclusive)</label><input type="date" value={f.endDate} min={f.startDate} onChange={e => setF({ ...f, endDate: e.target.value })} required /></div>
      <div><label>Note</label><input value={f.note} maxLength={200} onChange={e => setF({ ...f, note: e.target.value })} /></div></div>
      <button>Mark absent &amp; assign cover</button></form>
    <div className="card"><table><thead><tr><th>Absent</th><th>Covered by</th><th>From</th><th>To</th><th>Status</th><th>Note</th><th></th></tr></thead><tbody>
      {rows.map(d => <tr key={d.id}><td>{d.from_name}</td><td>{d.to_name}</td><td>{d.start_date}</td><td>{d.end_date}</td>
        <td><span className="pill">{d.status.toLowerCase()}</span></td><td>{d.note ?? ''}</td>
        <td><button className="ghost" onClick={() => show(d.id)}>What was done</button>{' '}
          {(admin || d.from_user_id === me.id) && (d.status === 'ACTIVE' || d.status === 'UPCOMING') && <button className="ghost" onClick={() => revoke(d.id)}>End cover</button>}</td></tr>)}
      {!rows.length && <tr><td colSpan={7} style={{ color: '#667085' }}>No cover marked.</td></tr>}</tbody></table></div>
    {act && <div className="card"><h3 style={{ marginTop: 0 }}>Noted by {act.notedBy} for {act.onBehalfOf}</h3>
      <table><thead><tr><th>When</th><th>Action</th><th>What</th></tr></thead><tbody>
        {act.actions.map((a: any, i: number) => <tr key={i}><td>{new Date(a.at).toLocaleString('en-IN')}</td><td>{a.action}</td><td>{a.table_name}</td></tr>)}
        {!act.actions.length && <tr><td colSpan={3} style={{ color: '#667085' }}>Nothing recorded.</td></tr>}</tbody></table>
      <button className="ghost" onClick={() => setAct(null)}>Close</button></div>}
  </>);
}
