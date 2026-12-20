'use client';
import { useEffect, useState } from 'react';
import { api, errText, inr } from '@/lib/api';

export default function Reports() {
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const [from, setFrom] = useState(today.slice(0, 8) + '01'); const [to, setTo] = useState(today); const [r, setR] = useState<any>(null); const [err, setErr] = useState('');
  useEffect(() => { setErr(''); api(`/reports/pnl?from=${from}&to=${to}`).then(setR).catch(e => { setR(null); setErr(errText(e)); }); }, [from, to]);
  const Row = ({ l, v, b, neg }: { l: string; v: string; b?: boolean; neg?: boolean }) => <tr><td style={b ? { fontWeight: 600 } : { paddingLeft: 20 }}>{l}</td><td className={`n ${Number(v) < 0 ? 'low' : ''}`} style={b ? { fontWeight: 600 } : undefined}>{neg && Number(v) > 0 ? '− ' : ''}{inr(v)}</td></tr>;
  return (<><h2>Profit &amp; loss</h2>{err && <div className="err" role="alert">{err}</div>}
    <div className="card"><div className="row"><div><label>From</label><input type="date" value={from} onChange={e => setFrom(e.target.value)} /></div><div><label>To</label><input type="date" value={to} max={today} onChange={e => setTo(e.target.value)} /></div></div>
      {r && <><table><tbody>
        <Row l={`Sales (${r.invoices} invoices, before GST)`} v={r.revenue} b /><Row l="Credit notes for returns" v={r.creditNotes} neg /><Row l="Net sales" v={r.netRevenue} b />
        <Row l="Cost of goods sold" v={r.costOfGoodsSold} neg /><Row l="Gross profit" v={r.grossProfit} b />
        <Row l="Damaged / expired / lost stock" v={r.stockLosses} neg />
        {r.expensesByCategory.map((e: any) => <Row key={e.category} l={e.category} v={e.amount} neg />)}
        <Row l="Total expenses" v={r.expensesTotal} neg />
        <Row l={`Salaries${r.salaryMonths.length ? ` (${r.salaryMonths.join(', ')})` : ''}`} v={r.salaries} neg />
        <Row l="Net profit" v={r.netProfit} b /></tbody></table>
        <p style={{ color: '#667085' }}>{r.basis} Stock bought but not yet sold is not an expense: it is counted when sold. Pick whole months to include salaries.</p></>}</div></>);
}
