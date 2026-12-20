'use client';
import { useEffect, useState } from 'react';
import { api, errText } from '@/lib/api';
import { can, useMe } from '@/lib/me';

interface A { id: string; name: string; is_active: boolean }

export default function Areas() {
  const me = useMe(); const edit = can(me, 'masters.manage');
  const [rows, setRows] = useState<A[]>([]); const [customers, setCustomers] = useState<any[]>([]); const [name, setName] = useState(''); const [ed, setEd] = useState<{ id: string; name: string } | null>(null);
  const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const load = () => { api<A[]>('/areas').then(setRows).catch(e => setErr(errText(e))); api<any[]>('/customers').then(setCustomers).catch(() => undefined); };
  useEffect(load, []);
  const run = async (fn: () => Promise<unknown>, ok: string) => { setErr(''); setMsg(''); try { await fn(); setMsg(ok); load(); } catch (e) { setErr(errText(e)); } };
  const shops = (id: string) => customers.filter(c => c.area_id === id && c.is_active !== false).length;
  return (<>
    <h2>Delivery areas</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg" role="status">{msg}</div>}
    {edit && <form className="card" onSubmit={e => { e.preventDefault(); run(async () => { await api('/areas', { method: 'POST', body: { name } }); setName(''); }, 'Area added'); }}>
      <div className="row"><div><label>New area</label><input value={name} onChange={e => setName(e.target.value)} required /></div></div><button>Add area</button></form>}
    <div className="card"><table><thead><tr><th>Area</th><th className="n">Shops &amp; customers</th><th>Status</th><th></th></tr></thead><tbody>
      {rows.map(a => <tr key={a.id} style={a.is_active ? undefined : { opacity: 0.55 }}>
        <td>{ed?.id === a.id ? <input value={ed.name} onChange={e => setEd({ ...ed, name: e.target.value })} /> : a.name}</td><td className="n">{shops(a.id)}</td><td>{a.is_active ? 'Active' : <span className="low">Inactive</span>}</td>
        <td>{edit && (ed?.id === a.id ? <><button onClick={() => run(async () => { await api(`/areas/${a.id}`, { method: 'PATCH', body: { name: ed.name } }); setEd(null); }, 'Area renamed')}>Save</button>{' '}<button className="ghost" onClick={() => setEd(null)}>Cancel</button></>
          : <><button className="ghost" onClick={() => setEd({ id: a.id, name: a.name })}>Rename</button>{' '}
            <button className="ghost" onClick={() => { if (a.is_active && !window.confirm(`Switch off ${a.name}? Old bills keep this area; it will not be offered for new trips.`)) return; run(() => api(`/areas/${a.id}`, { method: 'PATCH', body: { isActive: !a.is_active } }), a.is_active ? 'Area switched off' : 'Area switched on'); }}>{a.is_active ? 'Switch off' : 'Switch on'}</button></>)}</td></tr>)}
      {!rows.length && <tr><td colSpan={4} className="sub">No areas yet.</td></tr>}</tbody></table>
      <p className="sub">Moving a shop to another area never changes its earlier bills.</p></div></>);
}
