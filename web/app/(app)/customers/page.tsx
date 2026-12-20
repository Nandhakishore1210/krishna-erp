'use client';
import { useEffect, useState } from 'react';
import { api, errText, inr } from '@/lib/api';
import { can, useMe } from '@/lib/me';

const WA = process.env.NEXT_PUBLIC_FEATURE_WHATSAPP === 'true';
export default function Customers() {
  const me = useMe(); const edit = can(me, 'customers.manage'); const credit = can(me, 'credit.override');
  const [rows, setRows] = useState<any[]>([]); const [areas, setAreas] = useState<any[]>([]); const [q, setQ] = useState(''); const [area, setArea] = useState('');
  const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const [drivers, setDrivers] = useState<any[]>([]); const [ed, setEd] = useState<any>(null);
  const [f, setF] = useState({ type: 'SHOP', name: '', ownerName: '', phone: '', address: '', areaId: '', creditLimit: '' });
  const load = () => api(`/customers?${area ? `areaId=${area}&` : ''}${q ? `q=${encodeURIComponent(q)}` : ''}`).then(setRows).catch(e => setErr(errText(e)));
  useEffect(() => { api('/areas').then(setAreas); api('/drivers').then(setDrivers).catch(() => undefined); }, []);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); /* eslint-disable-next-line */ }, [q, area]);
  async function add(e: React.FormEvent) {
    e.preventDefault(); setErr(''); setMsg('');
    try { await api('/customers', { method: 'POST', body: { type: f.type, name: f.name, areaId: f.areaId, ownerName: f.ownerName || undefined, phone: f.phone || undefined, address: f.address || undefined, creditLimit: f.creditLimit || undefined } });
      setMsg('Customer added'); setF({ ...f, name: '', ownerName: '', phone: '', address: '', creditLimit: '' }); load(); } catch (x) { setErr(errText(x)); }
  }
  const startEdit = (c: any) => { setErr(''); setMsg(''); setEd({ id: c.id, name: c.name, ownerName: c.owner_name ?? '', phone: c.phone ?? '', address: c.address ?? '', defaultDriverId: c.default_driver_id ?? '', creditLimit: c.credit_limit ?? '0', oldCredit: c.credit_limit ?? '0', isActive: c.is_active !== false, whatsappOptIn: !!c.whatsapp_opt_in, areaId: c.area_id, oldArea: c.area_id, type: c.type }); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  async function saveEdit(e: React.FormEvent) {
    e.preventDefault(); setErr(''); setMsg('');
    try {
      const body: any = { name: ed.name.trim(), ownerName: ed.ownerName, phone: ed.phone.trim(), address: ed.address, defaultDriverId: ed.defaultDriverId || null, isActive: ed.isActive };
      if (credit && String(ed.creditLimit) !== String(ed.oldCredit)) body.creditLimit = String(ed.creditLimit || '0');
      if (WA) body.whatsappOptIn = ed.whatsappOptIn && !!ed.phone.trim();
      await api(`/customers/${ed.id}`, { method: 'PATCH', body });
      if (ed.areaId !== ed.oldArea) await api(`/customers/${ed.id}/move`, { method: 'POST', body: { areaId: ed.areaId } });
      setMsg('Customer updated'); setEd(null); load();
    } catch (x) { setErr(errText(x)); }
  }
  async function consent(id: string, v: boolean) { setErr(''); try { await api(`/customers/${id}`, { method: 'PATCH', body: { whatsappOptIn: v } }); load(); } catch (x) { setErr(errText(x)); } }
  async function move(id: string, areaId: string) { setErr(''); try { await api(`/customers/${id}/move`, { method: 'POST', body: { areaId } }); load(); } catch (x) { setErr(errText(x)); } }
  return (<>
    <h2>Customers</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    {edit && ed && <form className="card" onSubmit={saveEdit} style={{ borderColor: '#2b3a8c' }}><h3 style={{ marginTop: 0 }}>Edit customer</h3><div className="row">
      <div><label>{ed.type === 'SHOP' ? 'Shop name' : 'Name'}</label><input value={ed.name} onChange={e => setEd({ ...ed, name: e.target.value })} required /></div>
      <div><label>Owner</label><input value={ed.ownerName} onChange={e => setEd({ ...ed, ownerName: e.target.value })} /></div>
      <div><label>Phone</label><input inputMode="tel" value={ed.phone} onChange={e => setEd({ ...ed, phone: e.target.value })} /></div>
      <div><label>Area</label><select value={ed.areaId} onChange={e => setEd({ ...ed, areaId: e.target.value })}>{areas.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></div>
      <div><label>Usual driver</label><select value={ed.defaultDriverId} onChange={e => setEd({ ...ed, defaultDriverId: e.target.value })}><option value="">None</option>{drivers.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>
      {credit && <div><label>Credit limit ₹ (0 = none)</label><input inputMode="decimal" value={ed.creditLimit} onChange={e => setEd({ ...ed, creditLimit: e.target.value })} /></div>}
      <div><label>Address</label><input value={ed.address} onChange={e => setEd({ ...ed, address: e.target.value })} /></div></div>
      <label style={{ display: 'block', margin: '8px 0' }}><input type="checkbox" checked={ed.isActive} onChange={e => setEd({ ...ed, isActive: e.target.checked })} /> Active (untick to stop billing this customer)</label>
      {WA && <label style={{ display: 'block', margin: '8px 0' }}><input type="checkbox" checked={ed.whatsappOptIn} onChange={e => setEd({ ...ed, whatsappOptIn: e.target.checked })} disabled={!ed.phone.trim()} /> Agreed to receive WhatsApp messages</label>}
      <div style={{ display: 'flex', gap: 8 }}><button>Save changes</button><button type="button" className="ghost" onClick={() => setEd(null)}>Cancel</button></div></form>}
    {edit && <form className="card" onSubmit={add}><h3 style={{ marginTop: 0 }}>New customer</h3><div className="row">
      <div><label>Type</label><select value={f.type} onChange={e => setF({ ...f, type: e.target.value })}><option value="SHOP">Shop</option><option value="INDIVIDUAL">Individual</option></select></div>
      <div><label>{f.type === 'SHOP' ? 'Shop name' : 'Name'}</label><input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} required /></div>
      {f.type === 'SHOP' && <div><label>Owner</label><input value={f.ownerName} onChange={e => setF({ ...f, ownerName: e.target.value })} /></div>}
      <div><label>Phone</label><input inputMode="tel" value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} /></div>
      <div><label>Area</label><select value={f.areaId} onChange={e => setF({ ...f, areaId: e.target.value })} required><option value="">Select…</option>{areas.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></div>
      {credit && <div><label>Credit limit ₹ (0 = none)</label><input inputMode="decimal" value={f.creditLimit} onChange={e => setF({ ...f, creditLimit: e.target.value })} /></div>}
      <div><label>Address</label><input value={f.address} onChange={e => setF({ ...f, address: e.target.value })} /></div></div><button>Add customer</button></form>}
    <div className="card"><div className="row"><div><label>Search</label><input value={q} onChange={e => setQ(e.target.value)} placeholder="Name or phone" /></div>
      <div><label>Area</label><select value={area} onChange={e => setArea(e.target.value)}><option value="">All</option>{areas.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></div></div>
      <table><thead><tr><th>Name</th><th>Type</th><th>Phone</th>{WA && <th title="Agreed to receive WhatsApp messages">WhatsApp OK</th>}<th>Area</th><th className="n">Credit limit</th><th className="n">Outstanding</th>{edit && <th></th>}</tr></thead><tbody>
        {rows.map(c => <tr key={c.id}><td style={c.is_active === false ? { opacity: .55 } : undefined}>{c.name}{c.is_active === false && <span className="pill" style={{ marginLeft: 6 }}>inactive</span>}{c.name_ta && <div style={{ fontSize: 12, color: '#667085' }}>{c.name_ta}</div>}</td><td><span className="pill">{c.type.toLowerCase()}</span></td><td>{c.phone ?? '—'}</td>{WA && <td>{edit ? <input type="checkbox" checked={!!c.whatsapp_opt_in} disabled={!c.phone} onChange={e => consent(c.id, e.target.checked)} aria-label="WhatsApp consent" /> : c.whatsapp_opt_in ? '✓' : ''}</td>}
          <td>{edit ? <select value={c.area_id} onChange={e => move(c.id, e.target.value)}>{areas.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select> : c.area}</td>
          <td className="n">{Number(c.credit_limit) ? inr(c.credit_limit) : '—'}</td><td className={`n ${Number(c.outstanding) > 0 ? 'low' : ''}`}>{inr(c.outstanding ?? 0)}</td>{edit && <td><button className="ghost" onClick={() => startEdit(c)}>Edit</button></td>}</tr>)}</tbody></table></div>
  </>);
}
