'use client';
import { useEffect, useMemo, useState } from 'react';
import { api, errText, inr, num } from '@/lib/api';
import { downloadCsv } from '@/lib/csv';

type Period = 'day' | 'month' | 'year';
const pad = (n: number) => String(n).padStart(2, '0');
function range(p: Period, v: string): [string, string] {
  if (p === 'day') return [v, v];
  if (p === 'month') { const [y, m] = v.split('-').map(Number); return [`${y}-${pad(m)}-01`, `${y}-${pad(m)}-${pad(new Date(y, m, 0).getDate())}`]; }
  return [`${v}-01-01`, `${v}-12-31`];
}

export default function Downloads() {
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const [cat, setCat] = useState<any[]>([]); const [type, setType] = useState('sales'); const [period, setPeriod] = useState<Period>('day');
  const [val, setVal] = useState({ day: today, month: today.slice(0, 7), year: today.slice(0, 4) });
  const [rep, setRep] = useState<any>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { api('/reports/catalog').then(setCat).catch(e => setErr(errText(e))); }, []);
  const [from, to] = useMemo(() => range(period, val[period]), [period, val]);
  useEffect(() => { setErr(''); setRep(null); api(`/reports/export?type=${type}&from=${from}&to=${to}`).then(setRep).catch(e => setErr(errText(e))); }, [type, from, to]);
  const label = period === 'day' ? from : period === 'month' ? val.month : val.year;
  const fname = (id: string) => `krishna-${id}-${period === 'day' ? from : period === 'month' ? val.month : val.year}`;
  const fmt = (c: any, v: any) => c.money ? (v === '' || v == null ? '' : inr(v)) : c.num ? (v === '' ? '' : num(v)) : v;
  async function all() {
    setBusy(true); setErr('');
    try { for (const c of cat) { const r = await api(`/reports/export?type=${c.id}&from=${from}&to=${to}`); downloadCsv(fname(c.id), r.columns, r.rows, r.totals); await new Promise(x => setTimeout(x, 400)); } } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  }
  const cur = cat.find(c => c.id === type);
  return (<><h2 className="noprint">Reports &amp; downloads</h2>{err && <div className="err" role="alert">{err}</div>}
    <div className="card noprint"><div className="row">
      <div><label>Report</label><select value={type} onChange={e => setType(e.target.value)}>{cat.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}</select></div>
      <div><label>Period</label><select value={period} onChange={e => setPeriod(e.target.value as Period)}><option value="day">Daily</option><option value="month">Monthly</option><option value="year">Yearly</option></select></div>
      <div><label>{period === 'day' ? 'Date' : period === 'month' ? 'Month' : 'Year'}</label>
        {period === 'day' && <input type="date" value={val.day} max={today} onChange={e => e.target.value && setVal({ ...val, day: e.target.value })} />}
        {period === 'month' && <input type="month" value={val.month} max={today.slice(0, 7)} onChange={e => e.target.value && setVal({ ...val, month: e.target.value })} />}
        {period === 'year' && <input type="number" min={2020} max={Number(today.slice(0, 4))} value={val.year} onChange={e => /^\d{4}$/.test(e.target.value) && setVal({ ...val, year: e.target.value })} />}</div></div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
        <button disabled={!rep} onClick={() => rep && downloadCsv(fname(type), rep.columns, rep.rows, rep.totals)}>⬇ Download Excel/CSV</button>
        <button disabled={!rep} className="ghost" onClick={() => window.print()}>🖨 Print / Save as PDF</button>
        <button disabled={busy || !cat.length} className="ghost" onClick={all}>{busy ? 'Downloading…' : `⬇ All ${cat.length} reports for this ${period === 'day' ? 'day' : period}`}</button></div>
      {cur?.snapshot && <p style={{ color: '#667085' }}>This report shows the position <b>as of today</b>; the period does not change it.</p>}</div>
    {rep && <div className="card"><h3 style={{ marginTop: 0 }}>Krishna Food Products — {rep.title}</h3><div style={{ color: '#667085', marginBottom: 8 }}>{rep.snapshot ? `As of ${today}` : period === 'day' ? label : `${rep.from} to ${rep.to}`} · {rep.rows.length} row(s) · amounts in ₹</div>
      <div style={{ overflowX: 'auto' }}><table><thead><tr>{rep.columns.map((c: any) => <th key={c.key} className={c.money || c.num ? 'n' : ''}>{c.label}</th>)}</tr></thead><tbody>
        {rep.rows.map((r: any, i: number) => <tr key={i}>{rep.columns.map((c: any) => <td key={c.key} className={c.money || c.num ? 'n' : ''}>{fmt(c, r[c.key])}</td>)}</tr>)}
        {!rep.rows.length && <tr><td colSpan={rep.columns.length} style={{ color: '#667085' }}>No records for this period.</td></tr>}
        {rep.rows.length > 0 && Object.keys(rep.totals).length > 0 && <tr style={{ fontWeight: 700 }}>{rep.columns.map((c: any, i: number) => <td key={c.key} className={c.money ? 'n' : ''}>{i === 0 ? 'Total' : c.money ? inr(rep.totals[c.key]) : ''}</td>)}</tr>}</tbody></table></div></div>}</>);
}
