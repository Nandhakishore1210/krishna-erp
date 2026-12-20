'use client';
import { useState } from 'react';
import { api, errText } from '@/lib/api';

const HEAD = ['sno', 'shop', 'phone', 'opening_balance', 'credit_limit', 'whatsapp'];
function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ',' || ch === '\t') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); if (row.some(c => c.trim())) rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  row.push(cur); if (row.some(c => c.trim())) rows.push(row); return rows.map(r => r.map(c => c.trim()));
}

export default function ImportPage() {
  const [text, setText] = useState(''); const [res, setRes] = useState<any>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [parsed, setParsed] = useState<any[]>([]);
  function toRows() {
    const all = parseCsv(text); if (!all.length) throw new Error('Paste or upload some rows first');
    const first = all[0].map(h => h.toLowerCase().replace(/[^a-z]/g, '')); const hasHead = first.includes('sno') || first.includes('shop') || first.includes('phone');
    const idx = (k: string) => hasHead ? first.indexOf(k) : HEAD.indexOf(k === 'openingbalance' ? 'opening_balance' : k === 'creditlimit' ? 'credit_limit' : k);
    return (hasHead ? all.slice(1) : all).map(r => {
      const g = (k: string) => { const i = idx(k); return i >= 0 ? (r[i] ?? '').trim() : ''; };
      const o: any = {}; if (g('sno')) o.sourceNo = g('sno'); else if (g('shop')) o.name = g('shop');
      if (g('phone')) o.phone = g('phone'); if (g('openingbalance')) o.openingBalance = g('openingbalance').replace(/[,₹\s]/g, ''); if (g('creditlimit')) o.creditLimit = g('creditlimit').replace(/[,₹\s]/g, '');
      if (g('whatsapp')) o.whatsappOptIn = /^(y|yes|true|1)$/i.test(g('whatsapp')); return o;
    });
  }
  async function run(dryRun: boolean) {
    setErr(''); setBusy(true);
    try { const rows = dryRun ? toRows() : parsed; if (dryRun) setParsed(rows); setRes(await api('/import/customers', { method: 'POST', body: { dryRun, rows } })); } catch (x) { setErr(errText(x)); setRes(null); } finally { setBusy(false); }
  }
  async function file(e: React.ChangeEvent<HTMLInputElement>) { const f = e.target.files?.[0]; if (f) { setText(await f.text()); setRes(null); } }
  const template = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([HEAD.join(',') + '\n1,,9876543210,1500,4000,yes\n'], { type: 'text/csv' })); a.download = 'customers-template.csv'; a.click(); };
  const canCommit = res && res.dryRun && !res.committed && res.summary.errors === 0 && res.summary.changed > 0;
  return (<><h2>Import customer details</h2>{err && <div className="err" role="alert">{err}</div>}
    <div className="card"><p>Fill in mobile numbers, opening balances and credit limits for shops already in the system. Match each row by the shop's <b>S.NO</b> from the master list (or by exact shop name). Columns: <code>{HEAD.join(', ')}</code>. <code>whatsapp</code> = yes only if the shop has agreed to receive WhatsApp messages.</p>
      <div className="row"><button className="ghost" onClick={template}>Download template</button><input type="file" accept=".csv,.txt,.tsv" onChange={file} aria-label="Upload file" /></div>
      <label>Or paste rows here (from Excel or Google Sheets)</label><textarea rows={8} style={{ width: '100%' }} value={text} onChange={e => { setText(e.target.value); setRes(null); }} />
      <button disabled={busy || !text.trim()} onClick={() => run(true)}>Preview</button></div>
    {res && <div className="card"><p><b>{res.summary.total}</b> rows · <b>{res.summary.changed}</b> will change · {res.summary.unchanged} already up to date · <b className={res.summary.errors ? 'low' : ''}>{res.summary.errors}</b> with problems</p>
      {res.committed && <div className="okmsg">Imported. Nothing else to do.</div>}
      {res.summary.errors > 0 && <div className="err">Nothing is saved until every row is fixed. Correct the rows below and preview again.</div>}
      <table><thead><tr><th>#</th><th>Shop</th><th>What happens</th></tr></thead><tbody>
        {res.rows.map((r: any) => <tr key={r.line}><td>{r.line}</td><td>{r.customer ?? ''}</td><td className={r.status === 'ERROR' ? 'low' : ''}>{r.status === 'ERROR' ? r.error : r.changes.length ? r.changes.join('; ') : 'no change'}</td></tr>)}</tbody></table>
      {canCommit && <button disabled={busy} onClick={() => { if (window.confirm(`Save these ${res.summary.changed} changes? Opening balances cannot be edited afterwards.`)) run(false); }}>Save {res.summary.changed} changes</button>}</div>}</>);
}
