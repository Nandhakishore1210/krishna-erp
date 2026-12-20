'use client';
import { useEffect, useState } from 'react';
import { api, errText } from '@/lib/api';
import { useMe } from '@/lib/me';

interface U { id: string; name: string; phone: string; role: 'ADMIN' | 'MANAGER' | 'DRIVER'; is_active: boolean; locked_until: string | null; permissions: string[] }
interface P { code: string; description: string }

export default function Users() {
  const me = useMe(); const admin = me.role === 'ADMIN';
  const [rows, setRows] = useState<U[]>([]); const [cat, setCat] = useState<P[]>([]);
  const [err, setErr] = useState(''); const [secret, setSecret] = useState<{ who: string; pw: string } | null>(null);
  const [f, setF] = useState({ name: '', phone: '', role: 'DRIVER' });
  const [edit, setEdit] = useState<{ id: string; codes: string[] } | null>(null);
  const load = () => api<U[]>('/users').then(setRows).catch(e => setErr(errText(e)));
  useEffect(() => { load(); if (admin) api<P[]>('/users/permissions').then(setCat).catch(() => undefined); /* eslint-disable-next-line */ }, []);
  const run = async (fn: () => Promise<unknown>) => { setErr(''); try { await fn(); await load(); } catch (x) { setErr(errText(x)); } };

  const add = (e: React.FormEvent) => { e.preventDefault(); run(async () => {
    const r = await api<{ user: U; temporaryPassword: string }>('/users', { method: 'POST', body: f });
    setSecret({ who: `${r.user.name} (${r.user.phone})`, pw: r.temporaryPassword }); setF({ name: '', phone: '', role: 'DRIVER' }); }); };
  const reset = (u: U) => { if (!window.confirm(`Reset password for ${u.name}? They will be signed out everywhere.`)) return;
    run(async () => { const r = await api<{ temporaryPassword: string }>(`/users/${u.id}/reset-password`, { method: 'POST' }); setSecret({ who: `${u.name} (${u.phone})`, pw: r.temporaryPassword }); }); };
  const toggle = (u: U) => { if (u.is_active && !window.confirm(`Deactivate ${u.name}? They are signed out immediately.`)) return;
    run(() => api(`/users/${u.id}`, { method: 'PATCH', body: { isActive: !u.is_active } })); };
  const signOut = (u: U) => run(() => api(`/users/${u.id}/revoke-sessions`, { method: 'POST' }));
  const savePerms = () => edit && run(async () => { await api(`/users/${edit.id}/permissions`, { method: 'PUT', body: { codes: edit.codes } }); setEdit(null); });
  const canTouch = (u: U) => admin || u.role === 'DRIVER';

  return (<>
    <h2>Users &amp; permissions</h2>{err && <div className="err" role="alert">{err}</div>}
    {secret && <div className="card" role="alert" style={{ borderColor: '#f79009' }}>
      <b>One-time password for {secret.who}</b>
      <p style={{ fontSize: 22, letterSpacing: 1, fontFamily: 'monospace', margin: '8px 0' }}>{secret.pw}</p>
      <p style={{ color: '#667085', margin: 0 }}>Shown only now and not stored. Give it to the user privately and ask them to change it under My account.</p>
      <button className="ghost" style={{ marginTop: 8 }} onClick={() => { navigator.clipboard?.writeText(secret.pw).catch(() => undefined); }}>Copy</button>{' '}
      <button onClick={() => setSecret(null)}>Done</button></div>}
    <form className="card" onSubmit={add}><h3 style={{ marginTop: 0 }}>New user</h3><div className="row">
      <div><label>Name</label><input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} required /></div>
      <div><label>Phone (login)</label><input inputMode="tel" value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} required /></div>
      <div><label>Role</label><select value={f.role} onChange={e => setF({ ...f, role: e.target.value })}>
        <option value="DRIVER">Driver</option>{admin && <option value="MANAGER">Manager</option>}{admin && <option value="ADMIN">Admin</option>}</select></div></div>
      <button>Create user</button></form>
    <div className="card"><table><thead><tr><th>Name</th><th>Phone</th><th>Role</th><th>Status</th><th>Permissions</th><th></th></tr></thead><tbody>
      {rows.map(u => <tr key={u.id}><td>{u.name}</td><td>{u.phone}</td><td><span className="pill">{u.role.toLowerCase()}</span></td>
        <td>{u.is_active ? (u.locked_until && new Date(u.locked_until) > new Date() ? 'Locked' : 'Active') : <span className="low">Inactive</span>}</td>
        <td>{u.role === 'ADMIN' ? 'All' : u.role === 'DRIVER' ? '—' : `${u.permissions.length} granted`}{admin && u.role === 'MANAGER' && <> <a href="#" onClick={e => { e.preventDefault(); setEdit({ id: u.id, codes: u.permissions }); }}>edit</a></>}</td>
        <td>{canTouch(u) && u.id !== me.id && <>
          <button className="ghost" onClick={() => reset(u)}>Reset password</button>{' '}
          <button className="ghost" onClick={() => signOut(u)}>Sign out</button>{' '}
          <button className="ghost" onClick={() => toggle(u)}>{u.is_active ? 'Deactivate' : 'Activate'}</button></>}</td></tr>)}</tbody></table></div>
    {edit && <div className="card"><h3 style={{ marginTop: 0 }}>Permissions — {rows.find(r => r.id === edit.id)?.name}</h3>
      {cat.map(p => <label key={p.code} style={{ display: 'block', margin: '6px 0' }}>
        <input type="checkbox" style={{ width: 'auto' }} checked={edit.codes.includes(p.code)}
          onChange={e => setEdit({ ...edit, codes: e.target.checked ? [...edit.codes, p.code] : edit.codes.filter(c => c !== p.code) })} /> {p.description} <small style={{ color: '#667085' }}>({p.code})</small></label>)}
      <button onClick={savePerms}>Save</button>{' '}<button className="ghost" onClick={() => setEdit(null)}>Cancel</button>
      <p style={{ color: '#667085' }}>Changes apply on the user&apos;s next request. Admins always have every permission.</p></div>}
  </>);
}
