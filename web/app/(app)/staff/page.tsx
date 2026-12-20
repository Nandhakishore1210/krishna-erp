'use client';
import { useEffect, useState } from 'react';
import { api, errText, inr } from '@/lib/api';

const blank = { name: '', phone: '', designation: '', payType: 'MONTHLY', amount: '', joinedOn: '' };

export default function Staff() {
  const [rows, setRows] = useState<any[]>([]); const [all, setAll] = useState(false); const [f, setF] = useState(blank); const [edit, setEdit] = useState<string | null>(null);
  const [adv, setAdv] = useState({ employeeId: '', amount: '', reason: '' }); const [advs, setAdvs] = useState<any[]>([]); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const load = () => { api(`/employees?all=${all}`).then(setRows).catch(e => setErr(errText(e))); api('/advances').then(setAdvs).catch(() => undefined); };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [all]);

  const body = () => ({ name: f.name, phone: f.phone || null, designation: f.designation || null, payType: f.payType, joinedOn: f.joinedOn || null,
    monthlySalary: f.payType === 'MONTHLY' ? (f.amount || null) : null, dailyRate: f.payType === 'DAILY' ? (f.amount || null) : null });
  async function save(e: React.FormEvent) {
    e.preventDefault(); setErr(''); setMsg('');
    try { await api(edit ? `/employees/${edit}` : '/employees', { method: edit ? 'PATCH' : 'POST', body: body() }); setMsg(edit ? 'Saved' : 'Employee added'); setF(blank); setEdit(null); load(); } catch (x) { setErr(errText(x)); }
  }
  function startEdit(r: any) { setEdit(r.id); setF({ name: r.name, phone: r.phone ?? '', designation: r.designation ?? '', payType: r.pay_type, amount: (r.pay_type === 'MONTHLY' ? r.monthly_salary : r.daily_rate) ?? '', joinedOn: r.joined_on ?? '' }); window.scrollTo(0, 0); }
  async function toggle(r: any) { try { await api(`/employees/${r.id}`, { method: 'PATCH', body: { isActive: !r.is_active } }); load(); } catch (x) { setErr(errText(x)); } }
  async function giveAdvance(e: React.FormEvent) {
    e.preventDefault(); setErr('');
    try { await api('/advances', { method: 'POST', body: { employeeId: adv.employeeId, advanceDate: today, amount: adv.amount, reason: adv.reason || undefined } }); setAdv({ employeeId: '', amount: '', reason: '' }); setMsg('Advance recorded'); load(); } catch (x) { setErr(errText(x)); }
  }
  async function voidAdv(id: string) { const reason = window.prompt('Reason for voiding this advance?'); if (!reason) return; try { await api(`/advances/${id}/void`, { method: 'POST', body: { reason } }); load(); } catch (x) { setErr(errText(x)); } }

  return (<><h2>Staff &amp; advances</h2><p style={{ color: '#667085' }}>Only the admin sees this page. Salaries are never shown to managers or drivers.</p>
    {err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    <div className="card"><h3 style={{ marginTop: 0 }}>{edit ? 'Edit employee' : 'Add employee'}</h3>
      <form onSubmit={save}><div className="row"><div><label>Name</label><input required value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></div>
        <div><label>Phone (optional)</label><input inputMode="numeric" maxLength={10} value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} /></div>
        <div><label>Role / designation</label><input value={f.designation} onChange={e => setF({ ...f, designation: e.target.value })} /></div>
        <div><label>Paid</label><select value={f.payType} onChange={e => setF({ ...f, payType: e.target.value })}><option value="MONTHLY">Monthly salary</option><option value="DAILY">Daily wage</option></select></div>
        <div><label>{f.payType === 'MONTHLY' ? 'Monthly salary ₹' : 'Daily rate ₹'}</label><input inputMode="decimal" value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} placeholder="can be added later" /></div>
        <div><label>Joined on</label><input type="date" value={f.joinedOn} onChange={e => setF({ ...f, joinedOn: e.target.value })} /></div></div>
        <button>{edit ? 'Save changes' : 'Add employee'}</button> {edit && <button type="button" className="ghost" onClick={() => { setEdit(null); setF(blank); }}>Cancel</button>}</form></div>

    <div className="card"><div className="row"><h3 style={{ margin: 0 }}>Employees</h3><label><input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} /> show inactive</label></div>
      <table><thead><tr><th>Name</th><th>Role</th><th>Phone</th><th>Pay</th><th className="n">Rate</th><th className="n">Advance owed</th><th></th></tr></thead><tbody>
        {rows.map(r => <tr key={r.id} style={r.is_active ? undefined : { opacity: 0.55 }}><td>{r.name}</td><td>{r.designation ?? ''}</td><td>{r.phone ?? ''}</td><td>{r.pay_type === 'MONTHLY' ? 'Monthly' : 'Daily'}</td>
          <td className="n">{(r.pay_type === 'MONTHLY' ? r.monthly_salary : r.daily_rate) ? inr(r.pay_type === 'MONTHLY' ? r.monthly_salary : r.daily_rate) : <span className="low">not set</span>}</td>
          <td className="n">{Number(r.advance_balance) > 0 ? inr(r.advance_balance) : ''}</td><td><button className="ghost" onClick={() => startEdit(r)}>Edit</button> <button className="ghost" onClick={() => toggle(r)}>{r.is_active ? 'Deactivate' : 'Activate'}</button></td></tr>)}
        {!rows.length && <tr><td colSpan={7} style={{ color: '#667085' }}>No employees yet.</td></tr>}</tbody></table></div>

    <div className="card"><h3 style={{ marginTop: 0 }}>Salary advance</h3>
      <form onSubmit={giveAdvance}><div className="row"><div><label>Employee</label><select required value={adv.employeeId} onChange={e => setAdv({ ...adv, employeeId: e.target.value })}><option value="">Select…</option>{rows.filter(r => r.is_active).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></div>
        <div><label>Amount ₹</label><input required inputMode="decimal" value={adv.amount} onChange={e => setAdv({ ...adv, amount: e.target.value })} /></div>
        <div><label>Reason</label><input value={adv.reason} onChange={e => setAdv({ ...adv, reason: e.target.value })} /></div></div><button>Record advance</button></form>
      <table><thead><tr><th>Date</th><th>Employee</th><th className="n">Amount</th><th>Reason</th><th></th></tr></thead><tbody>
        {advs.map(a => <tr key={a.id} style={a.voided_at ? { opacity: 0.5, textDecoration: 'line-through' } : undefined}><td>{a.advance_date}</td><td>{a.employee}</td><td className="n">{inr(a.amount)}</td><td>{a.reason ?? ''}</td><td>{!a.voided_at && <button className="ghost" onClick={() => voidAdv(a.id)}>Void</button>}</td></tr>)}</tbody></table>
      <p style={{ color: '#667085' }}>Advances are taken back through the monthly payslip (see Payroll).</p></div></>);
}
