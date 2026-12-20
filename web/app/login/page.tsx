'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, login, errText } from '@/lib/api';

export default function Login() {
  const r = useRouter(); const [phone, setPhone] = useState(''); const [pw, setPw] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  async function go(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr('');
    try { await login(phone.trim(), pw); const me = await api<{ role: string }>('/auth/me'); r.replace(me.role === 'DRIVER' ? '/driver' : '/dashboard'); } catch (x) { setErr(errText(x)); } finally { setBusy(false); }
  }
  return (
    <form className="card login" onSubmit={go}>
      <div style={{ textAlign: 'center', marginBottom: 12 }}><img src="/logo.png" alt="Krishna Food Products" style={{ height: 120 }} /><h2 style={{ margin: '8px 0 0', color: 'var(--brand)', textTransform: 'uppercase', letterSpacing: .5 }}>Krishna Food Products</h2><div style={{ color: '#667085', fontSize: 13 }}>Traditional flours, oils &amp; batter · Since 2000</div></div>
      <label htmlFor="p">Phone</label><input id="p" inputMode="tel" autoComplete="username" value={phone} onChange={e => setPhone(e.target.value)} required />
      <div style={{ height: 12 }} />
      <label htmlFor="w">Password</label><input id="w" type="password" autoComplete="current-password" value={pw} onChange={e => setPw(e.target.value)} required />
      {err && <div className="err" role="alert">{err}</div>}
      <div style={{ height: 12 }} /><button disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
  );
}
