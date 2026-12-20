'use client';
import { useEffect, useState } from 'react';
import { api, errText, inr } from '@/lib/api';
import { useMe } from '@/lib/me';

export default function Settlements() {
  const me = useMe();
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const [drivers, setDrivers] = useState<any[]>([]); const [driverId, setDriverId] = useState(''); const [date, setDate] = useState(today);
  const [exp, setExp] = useState<any>(null); const [hist, setHist] = useState<any[]>([]); const [bal, setBal] = useState<any[]>([]);
  const [handed, setHanded] = useState(''); const [notes, setNotes] = useState(''); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const reload = () => { api('/settlements').then(setHist).catch(() => undefined); api('/settlements/balances').then(setBal).catch(() => undefined); };
  const loadExp = () => { if (driverId) api(`/settlements/expected?driverId=${driverId}&date=${date}`).then(setExp).catch(e => setErr(errText(e))); };
  useEffect(() => { api('/drivers').then(setDrivers).catch(() => undefined); reload(); }, []);
  useEffect(() => { setExp(null); setMsg(''); loadExp(); /* eslint-disable-next-line */ }, [driverId, date]);
  const diff = exp && handed !== '' ? Number(handed) - Number(exp.expected.cash) : null;
  async function save(e: React.FormEvent) {
    e.preventDefault(); setErr('');
    try {
      const r = await api('/settlements', { method: 'POST', body: { driverId, settleDate: date, cashHanded: handed, notes: notes || undefined } });
      setMsg(Number(r.difference) === 0 ? 'Settled: cash matched.' : `Settled with a difference of ${inr(r.difference)}.`); setHanded(''); setNotes(''); reload(); loadExp();
    } catch (x) { setErr(errText(x)); }
  }
  async function voidIt(id: string) {
    const reason = window.prompt('Reason for voiding this settlement?'); if (!reason) return;
    try { await api(`/settlements/${id}/void`, { method: 'POST', body: { reason } }); reload(); setExp(null); loadExp(); } catch (x) { setErr(errText(x)); }
  }
  return (<><h2>Driver cash settlement</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    <div className="card"><div className="row"><div><label>Driver</label><select value={driverId} onChange={e => setDriverId(e.target.value)}><option value="">Select…</option>{drivers.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>
      <div><label>Date</label><input type="date" value={date} max={today} onChange={e => setDate(e.target.value)} /></div></div>
      {exp && <>
        <p>Cash collected: <b>{inr(exp.expected.cash)}</b> · UPI: {inr(exp.expected.upi)} · Bank: {inr(exp.expected.bank)} · {exp.expected.receipts} receipt(s)</p>
        <table><thead><tr><th>Receipt</th><th>Customer</th><th>Mode</th><th className="n">Amount</th></tr></thead><tbody>{exp.receipts.map((r: any) => <tr key={r.receipt_no}><td>{r.receipt_no}</td><td>{r.customer}</td><td>{r.mode}</td><td className="n">{inr(r.amount)}</td></tr>)}
          {!exp.receipts.length && <tr><td colSpan={4} style={{ color: '#667085' }}>No receipts on this day.</td></tr>}</tbody></table>
        {exp.driverCount && <div className="card" style={{ background: '#f7f8fb' }}><b>Driver's own cash count: {inr(exp.driverCount.counted_total)}</b>{' '}<span className={Number(exp.driverCount.difference) < 0 ? 'low' : ''}>({Number(exp.driverCount.difference) === 0 ? 'matches expected' : Number(exp.driverCount.difference) < 0 ? `short ${inr(-Number(exp.driverCount.difference))}` : `excess ${inr(exp.driverCount.difference)}`})</span>
          <div style={{ color: '#667085' }}>{Object.entries(exp.driverCount.denominations as Record<string, number>).sort((x, y) => Number(y[0]) - Number(x[0])).map(([d, n]) => `₹${d} × ${n}`).join(' · ')}</div>
          {exp.driverCount.notes && <div>Driver's note: {exp.driverCount.notes}</div>}
          {!exp.settlement && <button type="button" className="ghost" onClick={() => setHanded(String(Number(exp.driverCount.counted_total)))}>Use this as cash handed over</button>}</div>}
        {!exp.driverCount && !exp.settlement && <p style={{ color: '#667085' }}>The driver has not submitted a cash count for this day yet.</p>}
        {exp.settlement ? <p className="okmsg">Already settled: handed {inr(exp.settlement.cash_handed)}, difference {inr(exp.settlement.difference)}.</p> :
          <form onSubmit={save} style={{ marginTop: 12 }}><div className="row"><div><label>Cash handed over ₹</label><input inputMode="decimal" value={handed} onChange={e => setHanded(e.target.value)} required /></div>
            <div><label>Note {diff !== null && diff !== 0 ? '(required: explain the difference)' : ''}</label><input value={notes} onChange={e => setNotes(e.target.value)} required={diff !== null && diff !== 0} /></div></div>
            {diff !== null && <p className={diff < 0 ? 'low' : ''}>{diff === 0 ? 'Matches.' : diff < 0 ? `Short by ${inr(-diff)}` : `Excess of ${inr(diff)}`}</p>}
            <button>Record settlement</button></form>}</>}</div>
    <div className="card"><h3 style={{ marginTop: 0 }}>Running difference per driver</h3><table><thead><tr><th>Driver</th><th className="n">Net difference</th><th className="n">Settlements</th></tr></thead><tbody>
      {bal.map(b => <tr key={b.driver_id}><td>{b.driver}</td><td className={`n ${Number(b.net_difference) < 0 ? 'low' : ''}`}>{inr(b.net_difference)}</td><td className="n">{b.settlements}</td></tr>)}</tbody></table>
      <p style={{ color: '#667085' }}>Negative means the driver is short overall.</p></div>
    <div className="card"><h3 style={{ marginTop: 0 }}>History</h3><table><thead><tr><th>Date</th><th>Driver</th><th className="n">Expected</th><th className="n">Handed</th><th className="n">Difference</th><th>Note</th><th>By</th><th></th></tr></thead><tbody>
      {hist.map(h => <tr key={h.id} style={h.voided_at ? { opacity: 0.5, textDecoration: 'line-through' } : undefined}><td>{h.settle_date}</td><td>{h.driver}</td><td className="n">{inr(h.expected_cash)}</td><td className="n">{inr(h.cash_handed)}</td><td className={`n ${Number(h.difference) < 0 ? 'low' : ''}`}>{inr(h.difference)}</td><td>{h.notes ?? ''}</td><td>{h.received_by}</td>
        <td>{me.role === 'ADMIN' && !h.voided_at && <button className="ghost" onClick={() => voidIt(h.id)}>Void</button>}</td></tr>)}</tbody></table></div></>);
}
