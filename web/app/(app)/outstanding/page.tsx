'use client';
import { useEffect, useState } from 'react';
import { api, errText, inr } from '@/lib/api';
import { can, useMe } from '@/lib/me';

export default function Outstanding() {
  const me = useMe(); const collect = can(me, 'payments.collect');
  const [rows, setRows] = useState<any[]>([]); const [areas, setAreas] = useState<any[]>([]); const [area, setArea] = useState('');
  const [err, setErr] = useState(''); const [msg, setMsg] = useState(''); const [pay, setPay] = useState<{ id: string; amount: string; mode: string } | null>(null);
  const load = () => api(`/outstanding${area ? `?areaId=${area}` : ''}`).then(setRows).catch(e => setErr(errText(e)));
  useEffect(() => { api('/areas').then(setAreas); }, []); useEffect(() => { load(); /* eslint-disable-next-line */ }, [area]);
  const total = rows.reduce((a, r) => a + Number(r.outstanding), 0);
  async function submit() { if (!pay) return; setErr(''); try { await api('/payments', { method: 'POST', body: { customerId: pay.id, amount: pay.amount, mode: pay.mode } }); setMsg('Payment recorded'); setPay(null); load(); } catch (x) { setErr(errText(x)); } }
  const colour = (d: number) => d > 30 ? 'low' : d > 14 ? '' : '';
  return (<>
    <h2>Outstanding</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    <div className="card"><div className="row"><div><label>Area</label><select value={area} onChange={e => setArea(e.target.value)}><option value="">All areas</option>{areas.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></div>
      <div><label>Total outstanding</label><b style={{ fontSize: 22 }}>{inr(total)}</b></div></div>
      <table><thead><tr><th>Customer</th><th>Area</th><th className="n">Outstanding</th><th className="n">Credit limit</th><th>Last payment</th><th className="n">Pending days</th><th></th></tr></thead><tbody>
        {rows.map(r => <tr key={r.customer_id}><td>{r.name}<div style={{ color: '#667085', fontSize: 12 }}>{r.phone}</div></td><td>{r.area}</td>
          <td className={`n ${Number(r.outstanding) > 0 ? 'low' : ''}`}>{inr(r.outstanding)}</td><td className="n">{Number(r.credit_limit) ? inr(r.credit_limit) : '—'}</td>
          <td>{r.last_payment_at ? new Date(r.last_payment_at).toLocaleDateString('en-IN') : 'never'}</td><td className={`n ${colour(r.pending_days)}`}>{Number(r.outstanding) > 0 ? r.pending_days : '—'}</td>
          <td>{collect && (pay && pay.id === r.customer_id
            ? <span style={{ display: 'flex', gap: 4 }}><input style={{ width: 90 }} inputMode="decimal" placeholder="₹" value={pay.amount} onChange={e => setPay(p => p && { ...p, amount: e.target.value })} />
              <select value={pay.mode} onChange={e => setPay(p => p && { ...p, mode: e.target.value })}><option>CASH</option><option>UPI</option><option>BANK</option></select><button onClick={submit}>Save</button><button className="ghost" onClick={() => setPay(null)}>×</button></span>
            : Number(r.outstanding) > 0 && <button className="ghost" onClick={() => setPay({ id: r.customer_id, amount: r.outstanding, mode: 'CASH' })}>Collect</button>)}</td></tr>)}
        {!rows.length && <tr><td colSpan={7} style={{ color: '#667085' }}>Nobody owes anything.</td></tr>}</tbody></table></div>
  </>);
}
