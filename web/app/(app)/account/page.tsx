'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, errText, logout } from '@/lib/api';

export default function Account() {
  const r = useRouter(); const [f, setF] = useState({ currentPassword: '', newPassword: '', again: '' }); const [err, setErr] = useState('');
  async function save(e: React.FormEvent) {
    e.preventDefault(); setErr('');
    if (f.newPassword !== f.again) return setErr('The new passwords do not match');
    try { await api('/users/me/password', { method: 'POST', body: { currentPassword: f.currentPassword, newPassword: f.newPassword } }); await logout(); r.replace('/login'); }
    catch (x) { setErr(errText(x)); }
  }
  return (<><h2>My account</h2>{err && <div className="err" role="alert">{err}</div>}
    <form className="card" onSubmit={save} style={{ maxWidth: 420 }}><h3 style={{ marginTop: 0 }}>Change password</h3>
      <label>Current password</label><input type="password" autoComplete="current-password" value={f.currentPassword} onChange={e => setF({ ...f, currentPassword: e.target.value })} required />
      <label>New password (10+ characters)</label><input type="password" autoComplete="new-password" minLength={10} value={f.newPassword} onChange={e => setF({ ...f, newPassword: e.target.value })} required />
      <label>New password again</label><input type="password" autoComplete="new-password" value={f.again} onChange={e => setF({ ...f, again: e.target.value })} required />
      <button>Change password</button><p style={{ color: '#667085' }}>You will be signed out and must sign in again.</p></form></>);
}
