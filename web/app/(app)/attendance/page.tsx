'use client';
import { useEffect, useState } from 'react';
import { api, errText } from '@/lib/api';

const OPTS: [string, string][] = [['PRESENT', 'Present'], ['HALF_DAY', 'Half day'], ['ABSENT', 'Absent'], ['PAID_LEAVE', 'Paid leave']];

export default function Attendance() {
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const [date, setDate] = useState(today); const [rows, setRows] = useState<any[]>([]); const [st, setSt] = useState<Record<string, string>>({}); const [wg, setWg] = useState<Record<string, string>>({}); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  useEffect(() => { setMsg(''); setErr(''); api(`/attendance?date=${date}`).then((r: any[]) => { setRows(r); const m: any = {}, w: any = {}; r.forEach(x => { if (x.status) m[x.employee_id] = x.status; if (x.wage) w[x.employee_id] = x.wage; }); setSt(m); setWg(w); }).catch(e => setErr(errText(e))); }, [date]);
  const markAll = (s: string) => { const m: any = {}; rows.forEach(r => m[r.employee_id] = s); setSt(m); };
  async function save() {
    setErr(''); const entries = rows.filter(r => st[r.employee_id]).map(r => ({ employeeId: r.employee_id, status: st[r.employee_id], wage: r.pay_type === 'DAILY' && st[r.employee_id] !== 'ABSENT' && wg[r.employee_id] ? wg[r.employee_id] : undefined }));
    if (!entries.length) { setErr('Choose a status for at least one person'); return; }
    try { await api('/attendance', { method: 'POST', body: { date, entries } }); setMsg(`Saved for ${entries.length} people`); } catch (x) { setErr(errText(x)); }
  }
  const unmarked = rows.filter(r => !st[r.employee_id]).length;
  return (<><h2>Attendance</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    <div className="card"><div className="row"><div><label>Date</label><input type="date" value={date} max={today} onChange={e => setDate(e.target.value)} /></div>
      <div><button className="ghost" onClick={() => markAll('PRESENT')}>Everyone present</button></div></div>
      <table><thead><tr><th>Name</th><th>Role</th><th>Status</th><th>Day's pay ₹ (daily staff)</th></tr></thead><tbody>
        {rows.map(r => <tr key={r.employee_id}><td>{r.name}</td><td>{r.designation ?? ''}</td><td>{OPTS.map(([v, l]) => <label key={v} style={{ marginRight: 12 }}><input type="radio" name={r.employee_id} checked={st[r.employee_id] === v} onChange={() => setSt({ ...st, [r.employee_id]: v })} /> {l}</label>)}</td><td>{r.pay_type === 'DAILY' && st[r.employee_id] && st[r.employee_id] !== 'ABSENT' ? <input style={{ width: 110 }} inputMode="decimal" placeholder="amount" value={wg[r.employee_id] ?? ''} onChange={e => setWg({ ...wg, [r.employee_id]: e.target.value })} aria-label={`Pay for ${r.name}`} /> : ''}</td></tr>)}
        {!rows.length && <tr><td colSpan={4} style={{ color: '#667085' }}>No employees on this date. The admin adds staff under Staff.</td></tr>}</tbody></table>
      {rows.length > 0 && <><p style={{ color: '#667085' }}>{unmarked} not marked. Managers can correct the last 3 days; the admin can change any date until payroll is run.</p><button onClick={save}>Save attendance</button></>}</div></>);
}
