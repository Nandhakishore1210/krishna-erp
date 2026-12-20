'use client';
import { useEffect, useState } from 'react';
import { api, errText, num } from '@/lib/api';
import { can, useMe } from '@/lib/me';

export default function Expiry() {
  const me = useMe(); const sweep = can(me, 'stock.adjust');
  const [rows, setRows] = useState<any[]>([]); const [days, setDays] = useState('3'); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const load = () => api(`/stock/expiry?days=${days}`).then(setRows).catch(e => setErr(errText(e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [days]);
  async function doSweep() {
    if (!window.confirm('Move all expired stock into the Expired location? This is recorded in the stock ledger.')) return;
    setErr(''); try { const r = await api('/stock/expiry/sweep', { method: 'POST' }); setMsg(r.count ? `Moved ${r.count} batch(es) to Expired` : 'Nothing to move'); load(); } catch (x) { setErr(errText(x)); } }
  const expired = rows.filter(r => r.status === 'EXPIRED');
  return (<><h2>Expiry</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    <div className="card"><div className="row"><div><label>Show stock expiring within (days)</label><input type="number" min={0} max={365} value={days} onChange={e => setDays(e.target.value)} /></div>
      {sweep && <div><button disabled={!expired.length} onClick={doSweep}>Move expired stock out ({expired.length})</button></div>}</div>
      <table><thead><tr><th>Item</th><th>Batch</th><th>Expiry</th><th>Days left</th><th>Where</th><th className="n">Qty</th><th>Status</th></tr></thead><tbody>
        {rows.map((r, i) => <tr key={i}><td>{r.item}</td><td>{r.batch_no}</td><td>{r.expiry_date}</td><td className={r.days_left < 0 ? 'low' : ''}>{r.days_left}</td><td>{r.location}</td><td className="n">{num(r.qty)} {r.base_unit}</td><td><span className="pill">{r.status === 'EXPIRED' ? 'expired' : 'near expiry'}</span></td></tr>)}
        {!rows.length && <tr><td colSpan={7} style={{ color: '#667085' }}>Nothing expiring in this window.</td></tr>}</tbody></table></div></>);
}
