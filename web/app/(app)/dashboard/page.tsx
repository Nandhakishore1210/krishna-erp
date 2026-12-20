'use client';
import { useEffect, useMemo, useState } from 'react';
import { api, errText, inr, num } from '@/lib/api';

const NOT_SELLABLE = ['DAMAGED', 'EXPIRED', 'WASTAGE', 'IN_TRANSIT', 'INSPECTION'];
const Big = ({ label, value, warn }: { label: string; value: React.ReactNode; warn?: boolean }) => <div className="card"><label>{label}</label><b style={{ fontSize: 24 }} className={warn ? 'low' : ''}>{value}</b></div>;
const mode = (rows: { mode: string; amount: string }[], m: string) => rows?.find(r => r.mode === m)?.amount ?? '0';

export default function Dashboard() {
  const [dash, setDash] = useState<any>(null); const [stock, setStock] = useState<any[]>([]); const [areaLow, setAreaLow] = useState<any[]>([]); const [err, setErr] = useState('');
  useEffect(() => {
    api('/reports/dashboard').then(setDash).catch(e => setErr(errText(e)));
    api('/stock/on-hand').then(setStock).catch(() => undefined);
    api('/stock/area-minimums').then((a: any[]) => setAreaLow(a.filter(r => r.low))).catch(() => undefined);
  }, []);

  // stock grouped from the ledger rows the API returned
  const g = useMemo(() => {
    const rows: any[] = dash?.stockRows ?? []; const sellable = rows.filter(r => !NOT_SELLABLE.includes(r.location_type));
    const byItem = (list: any[]) => { const m = new Map<string, { name: string; unit: string; kind: string; qty: number; min: number }>();
      list.forEach(r => { const t = m.get(r.item_id) ?? { name: r.item, unit: r.unit, kind: r.kind, qty: 0, min: Number(r.min_stock) }; t.qty += Number(r.qty); m.set(r.item_id, t); }); return [...m.values()]; };
    const items = byItem(sellable);
    return {
      raw: items.filter(t => t.kind === 'RAW'), packaging: items.filter(t => t.kind === 'PACKAGING'), finished: items.filter(t => t.kind === 'FINISHED'),
      damaged: byItem(rows.filter(r => r.location_type === 'DAMAGED')), expired: byItem(rows.filter(r => r.location_type === 'EXPIRED')),
      vehicle: rows.filter(r => r.location_type === 'VEHICLE'), area: rows.filter(r => r.area && r.location_type !== 'VEHICLE'), warehouse: rows.filter(r => ['WAREHOUSE', 'FACTORY'].includes(r.location_type)),
      low: items.filter(t => t.min > 0 && t.qty < t.min),
    };
  }, [dash]);
  const soon = stock.filter(r => r.expiry_date && new Date(r.expiry_date) < new Date(Date.now() + 2 * 864e5));
  const lst = (t: { name: string; unit: string; qty: number }[]) => t.length ? t.map(x => `${x.name} ${num(x.qty)} ${x.unit}`).join(' · ') : '—';
  const keyRaw = (n: string) => g.raw.filter(t => t.name.toLowerCase().includes(n));
  if (!dash) return <><h2>Dashboard</h2>{err ? <div className="err">{err}</div> : <p>Loading…</p>}</>;
  const { sales, production, outstanding, drivers, financial } = dash;
  const exp = (s: string) => dash.expensesToday?.find((e: any) => e.status === s) ?? { n: 0, amount: '0' };
  const tripN = (s: string) => drivers.trips.find((t: any) => t.status === s)?.n ?? 0;
  const net = Number(sales.month.total) - Number(sales.monthCreditNotes);

  return (<>
    <h2>Dashboard</h2>{err && <div className="err">{err}</div>}<div className="sub">As of {dash.asOf}. Everything below is calculated live from the books.</div>

    <h3>Sales</h3><div className="row">
      <Big label="Today" value={inr(sales.today.total)} /><Big label="Yesterday" value={inr(sales.yesterday.total)} /><Big label="Last 7 days" value={inr(sales.week.total)} /><Big label="This month" value={inr(sales.month.total)} />
      <Big label="All invoiced sales" value={inr(sales.allTime.total)} /></div>
    <div className="row">
      <Big label="This month after returns" value={inr(net)} /><Big label="This month discounts given" value={inr(sales.monthDiscounts)} />
      <Big label="Cash today" value={inr(mode(sales.collectedToday, 'CASH'))} /><Big label="UPI today" value={inr(mode(sales.collectedToday, 'UPI'))} /><Big label="Bank today" value={inr(mode(sales.collectedToday, 'BANK'))} />
      <Big label="Expenses today (approved)" value={inr(exp('APPROVED').amount)} /><Big label="Expenses awaiting approval" value={`${exp('PENDING').n} · ${inr(exp('PENDING').amount)}`} warn={exp('PENDING').n > 0} /><Big label="Credit given today" value={inr(sales.creditToday)} warn={Number(sales.creditToday) > 0} /><Big label="Pending from customers" value={`${inr(sales.pendingCustomers.total)} (${sales.pendingCustomers.n})`} warn /></div>

    <h3>Inventory</h3><div className="row">
      <Big label="Raw rice" value={lst(keyRaw('rice')) } /><Big label="Urad dal" value={lst(keyRaw('urad'))} /><Big label="Ragi" value={lst(keyRaw('ragi'))} /><Big label="Kambu" value={lst(keyRaw('kambu'))} /></div>
    <div className="card"><div><b>Raw materials:</b> {lst(g.raw)}</div><div style={{ marginTop: 6 }}><b>Packaging:</b> {lst(g.packaging)}</div><div style={{ marginTop: 6 }}><b>Finished goods:</b> {lst(g.finished)}</div>
      <div style={{ marginTop: 6 }}><b>Damaged:</b> <span className={g.damaged.length ? 'low' : ''}>{lst(g.damaged)}</span></div><div style={{ marginTop: 6 }}><b>Expired:</b> <span className={g.expired.length ? 'low' : ''}>{lst(g.expired)}</span></div></div>
    <div className="row"><Big label="Below minimum" value={g.low.length + areaLow.length} warn={g.low.length + areaLow.length > 0} /><Big label="Expiring within 2 days" value={soon.length} warn={soon.length > 0} /></div>
    <details className="card"><summary><b>Stock by warehouse, area and vehicle</b></summary><table><thead><tr><th>Where</th><th>Item</th><th className="n">Qty</th></tr></thead><tbody>
      {[...g.warehouse, ...g.area, ...g.vehicle].map((r, i) => <tr key={i}><td>{r.location}{r.area ? ` · ${r.area}` : ''}</td><td>{r.item}</td><td className="n">{num(r.qty)} {r.unit}</td></tr>)}
      {![...g.warehouse, ...g.area, ...g.vehicle].length && <tr><td colSpan={3} className="sub">No stock recorded.</td></tr>}</tbody></table></details>
    {(g.low.length > 0 || areaLow.length > 0) && <div className="card"><h3 style={{ marginTop: 0 }}>Low stock</h3><table><thead><tr><th>Where</th><th>Item</th><th className="n">On hand</th><th className="n">Minimum</th></tr></thead><tbody>
      {g.low.map(t => <tr key={t.name}><td>Overall</td><td>{t.name}</td><td className="n low">{num(t.qty)} {t.unit}</td><td className="n">{num(t.min)} {t.unit}</td></tr>)}
      {areaLow.map(r => <tr key={r.location_id + r.item_id}><td>{r.location}</td><td>{r.item}</td><td className="n low">{num(r.qty)} {r.base_unit}</td><td className="n">{num(r.min_qty)} {r.base_unit}</td></tr>)}</tbody></table></div>}

    <h3>Production today</h3><div className="card">
      {production.batches.length ? <table><thead><tr><th>Product</th><th className="n">Batches</th><th className="n">Output</th><th className="n">Wastage</th><th className="n">Cost</th></tr></thead><tbody>
        {production.batches.map((b: any) => <tr key={b.item}><td>{b.item}</td><td className="n">{b.n}</td><td className="n">{num(b.output)}</td><td className="n">{num(b.wastage)}</td><td className="n">{inr(b.cost)}</td></tr>)}</tbody></table> : <span className="sub">Nothing produced today.</span>}
      {production.consumed.length > 0 && <div style={{ marginTop: 8 }}><b>Used:</b> {production.consumed.map((c: any) => `${c.item} ${num(c.qty)} ${c.unit}${c.kind === 'PACKAGING' ? ' (pack)' : ''}`).join(' · ')}</div>}</div>

    <h3>Outstanding</h3><div className="row">
      <Big label="Customers owing" value={sales.pendingCustomers.n} /><Big label="Overdue (30+ days)" value={`${outstanding.overdue.n} · ${inr(outstanding.overdue.amount)}`} warn={outstanding.overdue.n > 0} />
      <Big label="Long pending (60+ days)" value={`${outstanding.longPending.n} · ${inr(outstanding.longPending.amount)}`} warn={outstanding.longPending.n > 0} /><Big label="Credit sales today" value={inr(sales.creditToday)} /><Big label="Owed to vendors" value={inr(outstanding.vendors)} /></div>

    <h3>Drivers</h3><div className="row">
      <Big label="Drivers (active / total)" value={`${drivers.active} / ${drivers.total}`} /><Big label="On a trip now" value={drivers.onTrip} /><Big label="Trips assigned today" value={tripN('ASSIGNED') + tripN('STOCK_LOADED')} />
      <Big label="Trips completed today" value={tripN('COMPLETED')} /><Big label="Trips cancelled today" value={tripN('CANCELLED')} /><Big label="Trips awaiting stock reconciliation" value={drivers.pendingReconciliation} warn={drivers.pendingReconciliation > 0} /></div>
    <div className="card"><table><thead><tr><th>Driver</th><th className="n">Trips</th><th className="n">Sales today</th><th className="n">Collected today</th></tr></thead><tbody>
      {drivers.today.map((d: any) => <tr key={d.driver}><td>{d.driver}</td><td className="n">{d.trips}</td><td className="n">{inr(d.sales)}</td><td className="n">{inr(d.collected)}</td></tr>)}
      {!drivers.today.length && <tr><td colSpan={4} className="sub">No active drivers.</td></tr>}</tbody></table></div>

    {financial && <><h3>Financial position — this month ({dash.month} to today)</h3><div className="row">
      <Big label="Revenue (invoiced)" value={inr(financial.revenue)} /><Big label="Net sales" value={inr(financial.netRevenue)} /><Big label="Cost of goods sold" value={inr(financial.costOfGoodsSold)} /><Big label="Manufacturing cost (batches)" value={inr(financial.manufacturingCost)} /></div>
      <div className="row"><Big label="Salaries" value={inr(financial.salaries)} /><Big label="Approved expenses" value={inr(financial.expensesTotal)} /><Big label="Gross profit" value={inr(financial.grossProfit)} />
        <Big label="Net profit" value={inr(financial.netProfit)} warn={Number(financial.netProfit) < 0} /><Big label="Net profit %" value={Number(financial.netRevenue) > 0 ? `${(Number(financial.netProfit) / Number(financial.netRevenue) * 100).toFixed(1)}%` : '—'} /></div>
      {financial.expensesByCategory.length > 0 && <div className="card"><b>Expenses by category:</b> {financial.expensesByCategory.map((e: any) => `${e.category} ${inr(e.amount)}`).join(' · ')}</div>}</>}
  </>);
}
