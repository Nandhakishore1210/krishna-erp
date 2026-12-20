'use client';
import { useEffect, useState } from 'react';
import { api, errText, inr } from '@/lib/api';

export default function Expenses() {
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10); const monthStart = today.slice(0, 8) + '01';
  const [from, setFrom] = useState(monthStart); const [to, setTo] = useState(today); const [cats, setCats] = useState<any[]>([]); const [data, setData] = useState<{ rows: any[]; total: string }>({ rows: [], total: '0' });
  const [f, setF] = useState({ expenseDate: today, categoryId: '', amount: '', mode: 'CASH', payee: '', note: '' }); const [txn, setTxn] = useState(() => crypto.randomUUID());
  const [newCat, setNewCat] = useState(''); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const load = () => api(`/expenses?from=${from}&to=${to}`).then(setData).catch(e => setErr(errText(e)));
  useEffect(() => { api('/expense-categories').then(setCats).catch(e => setErr(errText(e))); }, []);
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [from, to]);
  async function save(e: React.FormEvent) {
    e.preventDefault(); setErr(''); setMsg('');
    try { await api('/expenses', { method: 'POST', body: { clientTxnId: txn, ...f, payee: f.payee || undefined, note: f.note || undefined } }); setMsg('Expense recorded'); setF({ ...f, amount: '', payee: '', note: '' }); setTxn(crypto.randomUUID()); load(); } catch (x) { setErr(errText(x)); }
  }
  async function voidIt(id: string) { const reason = window.prompt('Reason for voiding this expense?'); if (!reason) return; try { await api(`/expenses/${id}/void`, { method: 'POST', body: { reason } }); load(); } catch (x) { setErr(errText(x)); } }
  async function addCat() { if (!newCat.trim()) return; try { await api('/expense-categories', { method: 'POST', body: { name: newCat } }); setNewCat(''); setCats(await api('/expense-categories')); } catch (x) { setErr(errText(x)); } }
  return (<><h2>Expenses</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    <div className="card"><form onSubmit={save}><div className="row"><div><label>Date</label><input type="date" value={f.expenseDate} max={today} onChange={e => setF({ ...f, expenseDate: e.target.value })} /></div>
      <div><label>Category</label><select required value={f.categoryId} onChange={e => setF({ ...f, categoryId: e.target.value })}><option value="">Select…</option>{cats.filter(c => c.is_active).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
      <div><label>Amount ₹</label><input required inputMode="decimal" value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} /></div>
      <div><label>Paid by</label><select value={f.mode} onChange={e => setF({ ...f, mode: e.target.value })}><option>CASH</option><option>UPI</option><option>BANK</option></select></div>
      <div><label>Paid to</label><input value={f.payee} onChange={e => setF({ ...f, payee: e.target.value })} /></div>
      <div><label>Note</label><input value={f.note} maxLength={200} onChange={e => setF({ ...f, note: e.target.value })} /></div></div><button>Record expense</button></form>
      <div className="row" style={{ marginTop: 8 }}><input placeholder="New category" value={newCat} onChange={e => setNewCat(e.target.value)} /><button className="ghost" onClick={addCat}>Add category</button></div></div>
    <div className="card"><div className="row"><div><label>From</label><input type="date" value={from} onChange={e => setFrom(e.target.value)} /></div><div><label>To</label><input type="date" value={to} onChange={e => setTo(e.target.value)} /></div></div>
      <table><thead><tr><th>Date</th><th>Category</th><th>Vehicle</th><th>Paid to</th><th>Note</th><th>Mode</th><th className="n">Amount</th><th>By</th><th></th></tr></thead><tbody>
        {data.rows.map(r => <tr key={r.id} style={r.voided_at ? { opacity: 0.5, textDecoration: 'line-through' } : undefined}><td>{r.expense_date}</td><td>{r.category}</td><td>{r.vehicle ?? ''}</td><td>{r.payee ?? ''}</td><td>{r.note ?? ''}</td><td>{r.mode}</td><td className="n">{inr(r.amount)}</td><td>{r.recorded_by}</td><td>{!r.voided_at && <button className="ghost" onClick={() => voidIt(r.id)}>Void</button>}</td></tr>)}
        {!data.rows.length && <tr><td colSpan={9} style={{ color: '#667085' }}>No expenses in this period.</td></tr>}</tbody>
        <tfoot><tr><td colSpan={6}><b>Total</b></td><td className="n"><b>{inr(data.total)}</b></td><td colSpan={2}></td></tr></tfoot></table></div></>);
}
