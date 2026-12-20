'use client';
import { useEffect, useState } from 'react';
import { api, errText, inr } from '@/lib/api';
import { can, useMe } from '@/lib/me';

interface Summary { rows: any[]; total: string; byStatus: { status: string; n: number; amount: string }[]; byPayment: { status: string; amount: string }[]; byCategory: { category: string; amount: string }[] }
const EMPTY: Summary = { rows: [], total: '0', byStatus: [], byPayment: [], byCategory: [] };
const toBase64 = (file: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] ?? ''); r.onerror = () => rej(new Error('Could not read the file')); r.readAsDataURL(file); });

export default function Expenses() {
  const me = useMe(); const approver = can(me, 'expenses.approve');
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10); const monthStart = today.slice(0, 8) + '01';
  const [from, setFrom] = useState(monthStart); const [to, setTo] = useState(today); const [status, setStatus] = useState(''); const [cats, setCats] = useState<any[]>([]); const [data, setData] = useState<Summary>(EMPTY);
  const [f, setF] = useState({ expenseDate: today, categoryId: '', amount: '', mode: 'CASH', paymentStatus: 'PAID', payee: '', note: '' }); const [file, setFile] = useState<File | null>(null); const [txn, setTxn] = useState(() => crypto.randomUUID());
  const [newCat, setNewCat] = useState(''); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const load = () => api(`/expenses?from=${from}&to=${to}${status ? `&status=${status}` : ''}`).then(setData).catch(e => setErr(errText(e)));
  useEffect(() => { api('/expense-categories').then(setCats).catch(e => setErr(errText(e))); }, []);
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [from, to, status]);
  const stat = (s: string) => data.byStatus.find(x => x.status === s) ?? { n: 0, amount: '0' };
  const paid = (s: string) => data.byPayment.find(x => x.status === s)?.amount ?? '0';

  async function save(e: React.FormEvent) {
    e.preventDefault(); setErr(''); setMsg('');
    if (file && file.size > 2 * 1024 * 1024) { setErr('The receipt must be under 2 MB'); return; }
    try {
      const r = await api('/expenses', { method: 'POST', body: { clientTxnId: txn, ...f, payee: f.payee || undefined, note: f.note || undefined } });
      if (file && !r.duplicate) await api(`/expenses/${r.id}/receipt`, { method: 'POST', body: { filename: file.name, mime: file.type, dataBase64: await toBase64(file) } }).catch(x => setErr(`Expense saved, but the receipt was not: ${errText(x)}`));
      setMsg(r.status === 'PENDING' ? 'Expense submitted for Admin approval' : 'Expense recorded'); setF({ ...f, amount: '', payee: '', note: '' }); setFile(null); setTxn(crypto.randomUUID()); load();
    } catch (x) { setErr(errText(x)); }
  }
  const run = async (fn: () => Promise<unknown>, ok?: string) => { setErr(''); setMsg(''); try { await fn(); if (ok) setMsg(ok); load(); } catch (x) { setErr(errText(x)); } };
  const voidIt = (id: string) => { const reason = window.prompt('Reason for voiding this expense?'); if (reason) run(() => api(`/expenses/${id}/void`, { method: 'POST', body: { reason } })); };
  const approve = (id: string) => run(() => api(`/expenses/${id}/decide`, { method: 'POST', body: { decision: 'APPROVE' } }), 'Expense approved');
  const reject = (id: string) => { const note = window.prompt('Reason for rejecting?'); if (note?.trim()) run(() => api(`/expenses/${id}/decide`, { method: 'POST', body: { decision: 'REJECT', note } }), 'Expense rejected'); };
  const markPaid = (id: string) => run(() => api(`/expenses/${id}/paid`, { method: 'POST' }), 'Marked as paid');
  async function openReceipt(id: string) {
    try { const r = await api<{ filename: string; mime: string; data_base64: string }>(`/expenses/${id}/receipt`); const bytes = Uint8Array.from(atob(r.data_base64), ch => ch.charCodeAt(0));
      window.open(URL.createObjectURL(new Blob([bytes], { type: r.mime })), '_blank', 'noopener'); } catch (x) { setErr(errText(x)); }
  }
  async function addCat() { if (!newCat.trim()) return; try { await api('/expense-categories', { method: 'POST', body: { name: newCat } }); setNewCat(''); setCats(await api('/expense-categories')); } catch (x) { setErr(errText(x)); } }
  const pill = (s: string) => <span className="pill" style={s === 'REJECTED' ? { background: '#fee4e2', color: '#b42318' } : s === 'PENDING' ? { background: '#fef0c7', color: '#93370d' } : undefined}>{s.toLowerCase()}</span>;

  return (<><h2>Expenses</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg" role="status">{msg}</div>}
    <div className="card"><div className="row">
      <div><label>Approved total</label><b style={{ fontSize: 20 }}>{inr(data.total)}</b></div>
      <div><label>Waiting for approval</label><b style={{ fontSize: 20 }} className={stat('PENDING').n ? 'low' : ''}>{stat('PENDING').n} · {inr(stat('PENDING').amount)}</b></div>
      <div><label>Rejected</label><b style={{ fontSize: 20 }}>{stat('REJECTED').n} · {inr(stat('REJECTED').amount)}</b></div>
      <div><label>Paid (approved)</label><b style={{ fontSize: 20 }}>{inr(paid('PAID'))}</b></div>
      <div><label>Not yet paid (approved)</label><b style={{ fontSize: 20 }} className={Number(paid('UNPAID')) ? 'low' : ''}>{inr(paid('UNPAID'))}</b></div></div>
      {data.byCategory.length > 0 && <div className="sub" style={{ marginTop: 8 }}>By category: {data.byCategory.map(c => `${c.category} ${inr(c.amount)}`).join(' · ')}</div>}</div>
    <div className="card"><form onSubmit={save}><div className="row"><div><label>Date</label><input type="date" value={f.expenseDate} max={today} onChange={e => setF({ ...f, expenseDate: e.target.value })} /></div>
      <div><label>Category</label><select required value={f.categoryId} onChange={e => setF({ ...f, categoryId: e.target.value })}><option value="">Select…</option>{cats.filter(c => c.is_active).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
      <div><label>Amount ₹</label><input required inputMode="decimal" value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} /></div>
      <div><label>Paid by</label><select value={f.mode} onChange={e => setF({ ...f, mode: e.target.value })}><option>CASH</option><option>UPI</option><option>BANK</option></select></div>
      <div><label>Payment</label><select value={f.paymentStatus} onChange={e => setF({ ...f, paymentStatus: e.target.value })}><option value="PAID">Paid</option><option value="UNPAID">Not paid yet</option></select></div>
      <div><label>Paid to</label><input value={f.payee} onChange={e => setF({ ...f, payee: e.target.value })} /></div>
      <div><label>Note</label><input value={f.note} maxLength={200} onChange={e => setF({ ...f, note: e.target.value })} /></div>
      <div><label>Receipt (photo or PDF)</label><input type="file" accept="image/jpeg,image/png,application/pdf" onChange={e => setFile(e.target.files?.[0] ?? null)} /></div></div>
      <button>{me.role === 'ADMIN' ? 'Record expense' : 'Submit for approval'}</button></form>
      <div className="row" style={{ marginTop: 8 }}><input placeholder="New category" value={newCat} onChange={e => setNewCat(e.target.value)} /><button className="ghost" onClick={addCat}>Add category</button></div></div>
    <div className="card"><div className="row"><div><label>From</label><input type="date" value={from} onChange={e => setFrom(e.target.value)} /></div><div><label>To</label><input type="date" value={to} onChange={e => setTo(e.target.value)} /></div>
      <div><label>Show</label><select value={status} onChange={e => setStatus(e.target.value)}><option value="">All</option><option value="PENDING">Waiting for approval</option><option value="APPROVED">Approved</option><option value="REJECTED">Rejected</option></select></div></div>
      <table><thead><tr><th>Date</th><th>Category</th><th>Vehicle</th><th>Paid to</th><th>Note</th><th>Mode</th><th className="n">Amount</th><th>Status</th><th>Payment</th><th>By</th><th></th></tr></thead><tbody>
        {data.rows.map(r => <tr key={r.id} style={r.voided_at || r.approval_status === 'REJECTED' ? { opacity: 0.55, textDecoration: r.voided_at ? 'line-through' : undefined } : undefined}>
          <td>{r.expense_date}</td><td>{r.category}</td><td>{r.vehicle ?? ''}</td><td>{r.payee ?? ''}</td><td>{r.note ?? ''}{r.decision_note ? <div className="sub">{r.decided_by}: {r.decision_note}</div> : null}</td><td>{r.mode}</td><td className="n">{inr(r.amount)}</td>
          <td>{pill(r.approval_status)}</td><td>{r.payment_status === 'PAID' ? 'Paid' : <span className="low">Not paid</span>}</td><td>{r.recorded_by}</td>
          <td>{r.has_receipt && <button className="ghost" onClick={() => openReceipt(r.id)}>Receipt</button>}{' '}
            {approver && r.approval_status === 'PENDING' && !r.voided_at && <><button onClick={() => approve(r.id)}>Approve</button>{' '}<button className="ghost" onClick={() => reject(r.id)}>Reject</button>{' '}</>}
            {r.payment_status === 'UNPAID' && r.approval_status !== 'REJECTED' && !r.voided_at && <><button className="ghost" onClick={() => markPaid(r.id)}>Mark paid</button>{' '}</>}
            {!r.voided_at && <button className="ghost" onClick={() => voidIt(r.id)}>Void</button>}</td></tr>)}
        {!data.rows.length && <tr><td colSpan={11} style={{ color: '#667085' }}>No expenses in this period.</td></tr>}</tbody>
        <tfoot><tr><td colSpan={6}><b>Approved total</b></td><td className="n"><b>{inr(data.total)}</b></td><td colSpan={4}></td></tr></tfoot></table></div></>);
}
