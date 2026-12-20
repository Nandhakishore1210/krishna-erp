'use client';
import { useEffect, useState } from 'react';
import { api, errText } from '@/lib/api';

export default function Messages() {
  const [d, setD] = useState<{ configured: boolean; rows: any[] }>({ configured: true, rows: [] }); const [status, setStatus] = useState(''); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const load = () => api(`/messages${status ? `?status=${status}` : ''}`).then(setD).catch(e => setErr(errText(e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [status]);
  async function flush() { setErr(''); try { const r = await api('/messages/flush', { method: 'POST' }); setMsg(r.configured ? `${r.results.length} message(s) tried` : 'WhatsApp is not connected'); load(); } catch (x) { setErr(errText(x)); } }
  async function retry(id: string) { try { await api(`/messages/${id}/retry`, { method: 'POST' }); load(); } catch (x) { setErr(errText(x)); } }
  return (<><h2>WhatsApp messages</h2>{err && <div className="err" role="alert">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    {!d.configured && <div className="err">WhatsApp Business is not connected. Messages wait in the queue and are sent once the server has the WhatsApp credentials (see the README, "WhatsApp Business").</div>}
    <div className="card"><div className="row"><div><label>Show</label><select value={status} onChange={e => setStatus(e.target.value)}><option value="">All</option><option value="QUEUED">Waiting</option><option value="SENT">Sent</option><option value="FAILED">Failed</option></select></div>
      <div><button onClick={flush} disabled={!d.configured}>Send waiting messages</button></div></div>
      <table><thead><tr><th>When</th><th>Customer</th><th>Invoice</th><th>Phone</th><th>Status</th><th></th></tr></thead><tbody>
        {d.rows.map(m => <tr key={m.id}><td>{new Date(m.created_at).toLocaleString('en-IN')}</td><td>{m.customer}</td><td>{m.invoice_no ?? ''}</td><td>{m.to_phone}</td>
          <td><span className="pill">{m.status.toLowerCase()}</span>{m.last_error && <div className="low" style={{ fontSize: 12 }}>{m.last_error}</div>}</td><td>{m.status === 'FAILED' && <button className="ghost" onClick={() => retry(m.id)}>Retry</button>}</td></tr>)}
        {!d.rows.length && <tr><td colSpan={6} style={{ color: '#667085' }}>No messages yet. Open an invoice and choose "Send via WhatsApp Business".</td></tr>}</tbody></table></div></>);
}
