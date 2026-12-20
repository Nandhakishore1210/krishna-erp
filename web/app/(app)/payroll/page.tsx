'use client';
import { useEffect, useState } from 'react';
import { api, errText, inr } from '@/lib/api';

export default function Payroll() {
  const now = new Date(Date.now() + 5.5 * 3600e3); const today = now.toISOString().slice(0, 10);
  const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  const [month, setMonth] = useState(prev); const [unmarked, setUnmarked] = useState('PRESENT'); const [rows, setRows] = useState<any[]>([]);
  const [skipped, setSkipped] = useState<any[]>([]); const [err, setErr] = useState(''); const [msg, setMsg] = useState(''); const [ed, setEd] = useState<Record<string, { adv: string; oth: string }>>({});
  const load = () => api(`/payroll?month=${month}`).then((r: any[]) => { setRows(r); const m: any = {}; r.forEach(p => m[p.id] = { adv: p.advance_deduction, oth: p.other_deduction }); setEd(m); }).catch(e => setErr(errText(e)));
  useEffect(() => { setSkipped([]); setMsg(''); load(); /* eslint-disable-next-line */ }, [month]);

  async function generate() {
    setErr(''); try { const r = await api('/payroll/generate', { method: 'POST', body: { month, unmarkedAs: unmarked } }); setSkipped(r.skipped); setMsg(`${r.created.length} payslip(s) prepared`); load(); } catch (x) { setErr(errText(x)); }
  }
  async function adjust(p: any) {
    setErr(''); try { await api(`/payroll/${p.id}`, { method: 'PATCH', body: { advanceDeduction: ed[p.id].adv || '0', otherDeduction: ed[p.id].oth || '0' } }); load(); } catch (x) { setErr(errText(x)); }
  }
  async function pay(p: any) {
    const mode = window.prompt(`Pay ${p.employee} ${inr(p.net)}. Mode (CASH / UPI / BANK)?`, 'CASH')?.toUpperCase(); if (!mode) return;
    try { await api(`/payroll/${p.id}/pay`, { method: 'POST', body: { paidOn: today, mode } }); setMsg(`${p.employee} paid`); load(); } catch (x) { setErr(errText(x)); }
  }
  async function voidIt(p: any) { const reason = window.prompt('Reason for voiding this payslip?'); if (!reason) return; try { await api(`/payroll/${p.id}/void`, { method: 'POST', body: { reason } }); load(); } catch (x) { setErr(errText(x)); } }
  const total = rows.reduce((a, p) => a + Number(p.net), 0);

  return (<><h2>Payroll</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    <div className="card"><div className="row"><div><label>Month</label><input type="month" value={month} max={today.slice(0, 7)} onChange={e => setMonth(e.target.value)} /></div>
      <div><label>Days with no attendance (monthly staff)</label><select value={unmarked} onChange={e => setUnmarked(e.target.value)}><option value="PRESENT">Count as present</option><option value="ABSENT">Count as absent</option></select></div>
      <div><button onClick={generate}>Prepare payslips</button></div></div>
      <p style={{ color: '#667085' }}>Daily-wage staff are paid the amount entered for each day in Attendance (or their standing daily rate). Preparing again replaces unpaid drafts; paid payslips are never changed.</p>
      {skipped.length > 0 && <div className="err">Skipped: {skipped.map(s => `${s.name} (${s.why})`).join(', ')}</div>}
      <table><thead><tr><th>Employee</th><th className="n">Days</th><th className="n">Gross</th><th className="n">Advance recovered</th><th className="n">Other deduction</th><th className="n">Net pay</th><th>Status</th><th></th></tr></thead><tbody>
        {rows.map(p => { const draft = p.status === 'DRAFT'; return <tr key={p.id}><td>{p.employee}<div style={{ color: '#667085', fontSize: 12 }}>{p.pay_type === 'MONTHLY' ? `₹${p.rate}/month` : `₹${p.rate}/day`}{p.unmarked_days > 0 ? ` · ${p.unmarked_days} unmarked` : ''}</div></td>
          <td className="n">{p.payable_days}</td><td className="n">{inr(p.gross)}</td>
          <td className="n">{draft ? <input style={{ width: 90 }} inputMode="decimal" value={ed[p.id]?.adv ?? ''} onChange={e => setEd({ ...ed, [p.id]: { ...ed[p.id], adv: e.target.value } })} title={`Owed: ${p.advance_balance}`} /> : inr(p.advance_deduction)}{draft && Number(p.advance_balance) > 0 && <div style={{ color: '#667085', fontSize: 12 }}>owed {inr(p.advance_balance)}</div>}</td>
          <td className="n">{draft ? <input style={{ width: 90 }} inputMode="decimal" value={ed[p.id]?.oth ?? ''} onChange={e => setEd({ ...ed, [p.id]: { ...ed[p.id], oth: e.target.value } })} /> : inr(p.other_deduction)}</td>
          <td className="n"><b>{inr(p.net)}</b></td><td><span className="pill">{p.status === 'PAID' ? `paid ${p.paid_on}` : 'draft'}</span></td>
          <td>{draft && <><button className="ghost" onClick={() => adjust(p)}>Update</button> <button onClick={() => pay(p)}>Pay</button> </>}<button className="ghost" onClick={() => voidIt(p)}>Void</button></td></tr>; })}
        {!rows.length && <tr><td colSpan={8} style={{ color: '#667085' }}>No payslips for this month yet.</td></tr>}</tbody>
        {rows.length > 0 && <tfoot><tr><td colSpan={5}><b>Total net pay</b></td><td className="n"><b>{inr(total.toFixed(2))}</b></td><td colSpan={2}></td></tr></tfoot>}</table></div></>);
}
