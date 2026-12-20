'use client';
import { useEffect, useState } from 'react';
import { api, errText, inr, num } from '@/lib/api';

export default function Dashboard() {
  const [stock, setStock] = useState<any[]>([]); const [vendors, setVendors] = useState<any[]>([]); const [err, setErr] = useState(''); const [areaLow, setAreaLow] = useState<any[]>([]);
  useEffect(() => { Promise.all([api('/stock/on-hand'), api('/vendors')]).then(([s, v]) => { setStock(s); setVendors(v); }).catch(e => setErr(errText(e))); api('/stock/area-minimums').then((a: any[]) => setAreaLow(a.filter(r => r.low))).catch(() => undefined); }, []);
  const totals = new Map<string, { name: string; unit: string; min: number; qty: number }>();
  stock.forEach(r => { const t = totals.get(r.item_id) ?? { name: r.item, unit: r.base_unit, min: Number(r.min_stock), qty: 0 };
    if (!['DAMAGED', 'EXPIRED', 'WASTAGE', 'IN_TRANSIT'].includes(r.location)) t.qty += Number(r.qty); totals.set(r.item_id, t); });
  const low = [...totals.values()].filter(t => t.min > 0 && t.qty < t.min);
  const soon = stock.filter(r => r.expiry_date && new Date(r.expiry_date) < new Date(Date.now() + 2 * 864e5));
  const payable = vendors.reduce((a, v) => a + Number(v.payable), 0);
  return (<>
    <h2>Dashboard</h2>{err && <div className="err">{err}</div>}
    <div className="row">
      <div className="card"><label>Stock lines</label><b style={{ fontSize: 26 }}>{stock.length}</b></div>
      <div className="card"><label>Below minimum</label><b style={{ fontSize: 26 }} className={low.length ? 'low' : ''}>{low.length}</b></div>
      <div className="card"><label>Expiring within 2 days</label><b style={{ fontSize: 26 }} className={soon.length ? 'low' : ''}>{soon.length}</b></div>
      <div className="card"><label>Owed to vendors</label><b style={{ fontSize: 26 }}>{inr(payable)}</b></div>
    </div>
    {areaLow.length > 0 && <div className="card"><h3>Low stock by area</h3><table><thead><tr><th>Area / location</th><th>Item</th><th className="n">On hand</th><th className="n">Minimum</th></tr></thead>
      <tbody>{areaLow.map(r => <tr key={r.location_id + r.item_id}><td>{r.location}</td><td>{r.item}</td><td className="n low">{num(r.qty)} {r.base_unit}</td><td className="n">{num(r.min_qty)} {r.base_unit}</td></tr>)}</tbody></table></div>}
    {low.length > 0 && <div className="card"><h3>Low stock</h3><table><thead><tr><th>Item</th><th className="n">On hand</th><th className="n">Minimum</th></tr></thead>
      <tbody>{low.map(t => <tr key={t.name}><td>{t.name}</td><td className="n low">{num(t.qty)} {t.unit}</td><td className="n">{num(t.min)} {t.unit}</td></tr>)}</tbody></table></div>}
  </>);
}
