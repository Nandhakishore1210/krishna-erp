'use client';
import { useEffect, useState } from 'react';
import { api, errText } from '@/lib/api';

export default function BusinessPage() {
  const [f, setF] = useState({ name: '', tagline: '', address: '', phone: '', email: '', gstin: '', productLine: '' }); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  useEffect(() => { api('/business').then(b => setF({ name: b.name ?? '', tagline: b.tagline ?? '', address: b.address ?? '', phone: b.phone ?? '', email: b.email ?? '', gstin: b.gstin ?? '', productLine: b.product_line ?? '' })).catch(e => setErr(errText(e))); }, []);
  async function save(e: React.FormEvent) { e.preventDefault(); setErr(''); setMsg(''); try { await api('/business', { method: 'PATCH', body: f }); setMsg('Saved. New bills use these details.'); } catch (x) { setErr(errText(x)); } }
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  return (<><h2>Business details</h2><p style={{ color: '#667085' }}>Printed at the top of every bill. Leave GSTIN empty if you do not have one.</p>
    {err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    <form className="card" onSubmit={save}><div className="row">
      <div><label>Business name</label><input required value={f.name} onChange={set('name')} /></div><div><label>Tagline</label><input value={f.tagline} onChange={set('tagline')} /></div>
      <div><label>Phone</label><input value={f.phone} onChange={set('phone')} /></div><div><label>Email</label><input type="email" value={f.email} onChange={set('email')} /></div>
      <div><label>GSTIN</label><input value={f.gstin} maxLength={15} onChange={set('gstin')} /></div></div>
      <label>Address</label><input value={f.address} onChange={set('address')} />
      <label style={{ marginTop: 12 }}>Products line (bottom of bill)</label><textarea rows={3} style={{ width: '100%', font: 'inherit', padding: 8, border: '1px solid #cdd2da', borderRadius: 8 }} value={f.productLine} onChange={set('productLine')} />
      <div style={{ height: 12 }} /><button>Save</button></form></>);
}
