'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError, errText, logout } from '@/lib/api';
import { Bundle, QItem, availableBase, clearAll, loadBundle, loadQueue, nextProvisional, notInBundle, outstandingNow, saveBundle, saveQueue } from '@/lib/offline';

const T = (en: string, ta: string) => `${en} · ${ta}`;
const num3 = (v: string | number) => Number(Number(v).toFixed(3)).toString();
const rs = (paise: number) => (paise / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
const paise = (s: string | number) => Math.round(Number(s) * 100);
type View = 'home' | 'history' | 'vstock' | 'profile' | 'areas' | 'customers' | 'customer' | 'return' | 'summary' | 'sale' | 'receipt' | 'queue' | 'report' | 'endtrip';

export default function Driver() {
  const router = useRouter();
  const [b, setB] = useState<Bundle | null>(null); const [q, setQ] = useState<QItem[]>([]); const [online, setOnline] = useState(true);
  const [view, setView] = useState<View>('home'); const [msg, setMsg] = useState(''); const [needLogin, setNeedLogin] = useState(false); const [busy, setBusy] = useState(false);
  const [tripId, setTripId] = useState(''); const [areaF, setAreaF] = useState(''); const [search, setSearch] = useState(''); const [cust, setCust] = useState<any>(null);
  const [cart, setCart] = useState<Record<string, string>>({}); const [pay, setPay] = useState({ amount: '', mode: 'CASH' }); const [receipt, setReceipt] = useState<QItem | null>(null);
  const [payOnly, setPayOnly] = useState({ amount: '', mode: 'CASH' });
  const [st, setSt] = useState(''); const [report, setReport] = useState<any>(null); const [cnt, setCnt] = useState<Record<string, string>>({}); const [cntNote, setCntNote] = useState('');
  const [retInvs, setRetInvs] = useState<any[]>([]); const [retInv, setRetInv] = useState<any>(null); const [retQty, setRetQty] = useState<Record<string, string>>({}); const [retType, setRetType] = useState('DAMAGED'); const [summary, setSummary] = useState<any>(null);
  const [hist, setHist] = useState<any[] | null>(null); const [vst, setVst] = useState<any[] | null>(null); const [prof, setProf] = useState<any>(null); const [pw, setPw] = useState({ currentPassword: '', newPassword: '', again: '' });
  const syncing = useRef(false);

  const persistQ = (n: QItem[]) => { setQ(n); saveQueue(n); };
  const refresh = useCallback(async (lite = false) => {
    try {
      const prev = loadBundle(); const d = await api<Bundle>(`/driver/today${lite && prev?.catalog ? '?lite=1' : ''}`);
      if (!d.catalog) d.catalog = prev?.catalog ?? [];
      setB(d); saveBundle(d); setNeedLogin(false); return d; }
    catch (e) { if (e instanceof ApiError && e.status === 401) setNeedLogin(true); return null; }
  }, []);

  const syncNow = useCallback(async () => {
    if (syncing.current) return; const queue = loadQueue(); const pending = queue.filter(x => x.status === 'PENDING'); if (!pending.length) return;
    syncing.current = true; setBusy(true);
    try {
      const r = await api<{ results: any[]; serverTime: string }>('/driver/sync', { method: 'POST', body: { sales: pending.filter(x => x.kind === 'sale').map(x => x.payload), payments: pending.filter(x => x.kind === 'payment').map(x => x.payload), returns: pending.filter(x => x.kind === 'return').map(x => x.payload) } });
      const next = queue.map(x => { const res = r.results.find(y => y.clientTxnId === x.payload.clientTxnId); if (!res || x.status !== 'PENDING') return x;
        if (res.status === 'OK' || res.status === 'DUPLICATE') return { ...x, status: 'SYNCED' as const, syncedAt: r.serverTime, invoiceId: x.kind === 'sale' ? res.id : undefined, invoiceNo: res.invoiceNo ?? res.receiptNo ?? res.returnNo ?? res.return_no, grandTotal: res.grandTotal, error: undefined };
        return res.retry ? x : { ...x, status: 'REJECTED' as const, error: res.error }; });
      persistQ(next); setReceipt(cur => cur ? next.find(x => x.payload.clientTxnId === cur.payload.clientTxnId) ?? cur : cur);
      const rej = next.filter(x => x.status === 'REJECTED').length; setMsg(rej ? `${rej} item(s) were rejected — see Queue` : 'Synced ✓'); await refresh(true);
    } catch (e) { if (e instanceof ApiError && e.status === 401) setNeedLogin(true); else setMsg('No connection — saved on this phone, will sync later'); }
    finally { syncing.current = false; setBusy(false); }
  }, [refresh]);

  useEffect(() => {
    setB(loadBundle()); setQ(loadQueue()); setOnline(navigator.onLine);
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    const on = () => { setOnline(true); syncNow(); }; const off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    (async () => { if (navigator.onLine) { await syncNow(); await refresh(); } })();
    // keep trying while anything is waiting (weak signal comes and goes), and catch up when the app comes back to the screen
    const tick = setInterval(() => { if (navigator.onLine && loadQueue().some(x => x.status === 'PENDING')) syncNow(); }, 15000);
    const vis = () => { if (!document.hidden && navigator.onLine) { syncNow(); } };
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(tick); document.removeEventListener('visibilitychange', vis); window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, [refresh, syncNow]);

  const trip = b?.trips.find(t => t.id === tripId) ?? b?.trips[0];
  useEffect(() => { if (trip && !tripId) setTripId(trip.id); }, [trip, tripId]);
  const live = trip && ['STARTED', 'IN_PROGRESS'].includes(trip.status);
  const areaIds = new Set((trip?.areas ?? []).map((a: any) => a.id));
  const areaList: { id: string; name: string }[] = trip?.areas ?? [];
  const visitedIds = useMemo(() => { const v = new Set<string>(b?.visited ?? []); if (b) for (const x of q) if (notInBundle(b, x) && x.payload.customerId) v.add(x.payload.customerId); return v; }, [b, q]);
  const areaStats = (areaId: string) => { const shops = (b?.customers ?? []).filter(c => c.area_id === areaId); return { shops: shops.length, done: shops.filter(c => visitedIds.has(c.id)).length }; };
  const customers = useMemo(() => (b?.customers ?? []).filter(c => areaIds.has(c.area_id) && (!areaF || c.area_id === areaF) && (!search || c.name.toLowerCase().includes(search.toLowerCase()) || (c.name_ta ?? '').includes(search) || (c.phone ?? '').includes(search))), [b, trip, areaF, search]); // eslint-disable-line
  const pending = q.filter(x => x.status === 'PENDING').length, rejected = q.filter(x => x.status === 'REJECTED').length;

  const allPacks = b?.catalog ?? []; const packs = useMemo(() => !b || !trip ? [] : allPacks.filter(p => availableBase(b, q, trip.vehicle_location_id, p.item_id, allPacks) > 1e-9), [b, q, trip, allPacks]);   // only what is on the vehicle
  const priceOf = (p: any) => paise((cust?.type === 'INDIVIDUAL' ? p.price_individual : p.price_shop) ?? 0);
  const cartLines = Object.entries(cart).filter(([, v]) => Number(v) > 0).map(([packId, qty]) => { const p = allPacks.find(x => x.pack_id === packId)!; return { p, qty, amount: Math.round(Number(qty) * 1000 * priceOf(p) / 1000) }; });
  const total = Math.round(cartLines.reduce((a, l) => a + l.amount, 0) / 100) * 100;   // server rounds the bill to the rupee
  const itemAvail = (p: any) => b && trip ? availableBase(b, q, trip.vehicle_location_id, p.item_id, allPacks) : 0;
  const overStock = cartLines.find(l => Number(l.qty) * Number(l.p.conversion_qty) > itemAvail(l.p) + 1e-9);

  const paidNow = st === 'PAID_CASH' || st === 'PAID_UPI' ? total : st === 'PARTIAL' ? paise(pay.amount || 0) : 0;
  const payMode = st === 'PAID_UPI' ? 'UPI' : st === 'PARTIAL' ? pay.mode : 'CASH';
  const DENOMS = [500, 200, 100, 50, 20, 10, 5, 2, 1];
  const counted = DENOMS.reduce((a, d) => a + d * Math.max(0, Math.floor(Number(cnt[d] || 0))), 0);
  async function openReport() { setView('report'); setReport(null); try { setReport(await api('/driver/day-report')); } catch (e) { setMsg('Needs internet: ' + errText(e)); } }
  async function openEndTrip() {
    if (pending > 0) { setMsg(`Sync the ${pending} waiting item(s) first (open Queue), so the expected cash is complete`); return; }
    setView('endtrip'); setCnt({}); setCntNote(''); setReport(null); try { setReport(await api('/driver/day-report')); } catch (e) { setMsg('Needs internet: ' + errText(e)); }
  }
  async function submitCount() {
    if (!report) return; const diff = counted - paise(report.expectedCash) / 100;
    if (Math.abs(diff) > 0.001 && !cntNote.trim()) { setMsg('The count does not match the expected cash. Write why in the note.'); return; }
    if (!window.confirm(`Submit cash count ₹${counted}? You cannot change it afterwards.`)) return;
    const denominations: Record<string, number> = {}; for (const d of DENOMS) if (Number(cnt[d]) > 0) denominations[String(d)] = Math.floor(Number(cnt[d]));
    try { await api('/driver/end-trip', { method: 'POST', body: { denominations, notes: cntNote.trim() || undefined } }); setMsg('Cash count submitted. Hand the cash to the manager.'); setReport(await api('/driver/day-report')); setView('report'); } catch (e) { setMsg(errText(e)); }
  }
  function enqueue(item: Omit<QItem, 'status' | 'createdAt'>) {
    const it: QItem = { ...item, status: 'PENDING', createdAt: new Date().toISOString() }; persistQ([...loadQueue(), it]); setReceipt(it);
    if (navigator.onLine) syncNow(); else setMsg('Saved offline — it will sync automatically');
  }
  function submitSale() {
    if (!cust || !trip) return; if (!st) { setMsg('Choose Paid, UPI, Partial or Unpaid'); return; }
    const paid = paidNow; const mode = payMode;
    if (st === 'PARTIAL' && (paid <= 0 || paid >= total)) { setMsg('For partial payment enter an amount above ₹0 and below the bill total'); return; }
    if (paid > total) { setMsg('Payment is more than the bill'); return; }
    enqueue({ kind: 'sale', customerName: cust.name, total: String(total / 100), paid: String(paid / 100),
      view: cartLines.map(l => ({ name: `${l.p.item_name} (${l.p.pack_name})`, qty: l.qty, amount: String(l.amount / 100) })),
      payload: { clientTxnId: crypto.randomUUID(), provisionalNo: nextProvisional(), tripId: trip.id, customerId: cust.id, invoiceDate: new Date().toISOString(), offline: !navigator.onLine,
        lines: cartLines.map(l => ({ packId: l.p.pack_id, qty: l.qty })), payment: paid > 0 ? { amount: (paid / 100).toFixed(2), mode } : undefined } });
    setCart({}); setPay({ amount: '', mode: 'CASH' }); setSt(''); setView('receipt');
  }
  function submitPayment() {
    if (!cust || !trip || !(Number(payOnly.amount) > 0)) return;
    enqueue({ kind: 'payment', customerName: cust.name, total: payOnly.amount, payload: { clientTxnId: crypto.randomUUID(), tripId: trip.id, customerId: cust.id, amount: Number(payOnly.amount).toFixed(2), mode: payOnly.mode } });
    setPayOnly({ amount: '', mode: 'CASH' }); setView('receipt');
  }
  async function openReturn() {
    setRetInv(null); setRetQty({}); setView('return');
    try { const all = await api<any[]>('/driver/invoices'); setRetInvs(all.filter(i => i.customer === cust?.name && i.status === 'POSTED')); } catch (e) { setMsg('Needs internet to pick the invoice: ' + errText(e)); }
  }
  async function pickInvoice(id: string) { setRetQty({}); try { setRetInv(await api(`/driver/invoices/${id}`)); } catch (e) { setMsg(errText(e)); } }
  function submitReturn() {
    if (!cust || !retInv) return; const lines = Object.entries(retQty).filter(([, v]) => Number(v) > 0).map(([invoiceLineId, qty]) => ({ invoiceLineId, qty }));
    if (!lines.length) { setMsg('Enter a quantity to return'); return; }
    enqueue({ kind: 'return', customerName: cust.name, total: '0', payload: { clientTxnId: crypto.randomUUID(), tripId: trip?.id, customerId: cust.id, returnType: retType, lines } });
    setRetInv(null); setRetQty({}); setView('receipt');
  }
  async function openHistory() { setView('history'); setHist(null); try { setHist(await api('/driver/invoices')); } catch (e) { setMsg('Needs internet: ' + errText(e)); } }
  async function openVStock() { setView('vstock'); setVst(null); if (!trip) return; try { setVst(await api(`/driver/trips/${trip.id}/stock`)); } catch (e) { setMsg('Needs internet: ' + errText(e)); } }
  async function openProfile() { setView('profile'); setProf(null); setPw({ currentPassword: '', newPassword: '', again: '' }); try { setProf(await api('/driver/profile')); } catch { setProf({}); } }
  async function changePw(e: React.FormEvent) { e.preventDefault(); if (pw.newPassword !== pw.again) { setMsg('The new passwords do not match'); return; }
    if (pending && !window.confirm(`Changing the password signs you out. Sync the ${pending} waiting item(s) first. Continue anyway?`)) return;
    try { await api('/users/me/password', { method: 'POST', body: { currentPassword: pw.currentPassword, newPassword: pw.newPassword } }); await logout(); clearAll(); router.replace('/login'); } catch (x) { setMsg(errText(x)); } }
  async function openSummary() { setView('summary'); try { setSummary(await api('/driver/summary')); } catch (e) { setMsg('Needs internet: ' + errText(e)); } }
  async function startTrip() { try { await api(`/driver/trips/${trip.id}/start`, { method: 'POST', body: {} }); await refresh(); } catch (e) { setMsg(errText(e)); } }
  async function signOut() {
    if (pending && !window.confirm(`${pending} unsynced item(s) will be LOST if you sign out. Sign out anyway?`)) return;
    await logout(); clearAll(); router.replace('/login');
  }
  const waText = (r: QItem) => `Invoice ${r.invoiceNo ?? r.payload.provisionalNo ?? ''}\n${r.customerName}\n` + (r.view ?? []).map(l => `${l.name} x ${l.qty} = ₹${l.amount}`).join('\n') + `\nTotal ₹${r.total}${r.paid ? `\nPaid ₹${r.paid}` : ''}`;

  const Bar = ({ title, back }: { title: string; back?: View }) => <div className="bar noprint"><div>{back && <button onClick={() => setView(back)} aria-label="Back">←</button>} <b>{title}</b></div>
    <div><span title={online ? 'Online' : 'Offline'}>{online ? '●' : '○'}</span> {pending > 0 && <button onClick={() => setView('queue')}>⏳ {pending}</button>}</div></div>;

  if (!b) return <><Bar title="Driver" />{needLogin ? <button onClick={() => router.replace('/login')}>Sign in</button> : <p>{online ? 'Loading trip…' : 'Open the app once with internet to download today’s trip.'}</p>}</>;
  return (<>
    {needLogin && <div className="card err noprint">Session expired. Your {pending} saved item(s) are safe. <button onClick={() => router.replace('/login')}>Sign in to sync</button></div>}
    {msg && <div className="card noprint" onClick={() => setMsg('')}>{msg}</div>}

    {view === 'home' && <><Bar title={T('Today', 'இன்று')} />
      {b.trips.length === 0 && <div className="card">No trip assigned for today.</div>}
      {b.trips.length > 1 && <select value={trip?.id} onChange={e => setTripId(e.target.value)}>{b.trips.map(t => <option key={t.id} value={t.id}>{t.trip_no}</option>)}</select>}
      {trip && <div className="card"><b>{trip.trip_no}</b> <span className="pill">{trip.status.toLowerCase().replace('_', ' ')}</span>
        <div className="sub">{trip.areas.map((a: any) => a.name).join(', ')} {trip.destination_text ? `→ ${trip.destination_text}` : ''}</div>{trip.instructions && <div className="sub">{trip.instructions}</div>}
        {trip.status === 'STOCK_LOADED' && <button onClick={startTrip} disabled={!online}>{T('Start trip', 'பயணம் தொடங்கு')}</button>}
        {trip.status === 'ASSIGNED' && <div className="sub">Waiting for the manager to load stock.</div>}</div>}
      {live && <button onClick={() => { setAreaF(''); setView('areas'); }}>{T('Areas & shops', 'பகுதிகள் · கடைகள்')}</button>}
      <button className="ghost" style={{ background: '#fff', color: '#1b1f24', border: '1px solid #cdd2da' }} onClick={openReport}>{T('Day report (shops, pending, cash)', 'இன்றைய அறிக்கை')}</button>
      <button className="ghost" style={{ background: '#fff', color: '#1b1f24', border: '1px solid #cdd2da' }} onClick={openSummary}>{T('Today’s collection', 'இன்றைய வசூல்')}</button>
      {trip && trip.status !== 'ASSIGNED' && trip.status !== 'STOCK_LOADED' && <button onClick={openEndTrip} style={{ background: '#b4232c' }}>{T('End trip · count cash', 'பயணம் முடி · பணம் எண்ணு')}</button>}
      <button className="ghost" style={{ background: '#fff', color: '#1b1f24', border: '1px solid #cdd2da' }} onClick={() => setView('queue')}>{T('Queue', 'வரிசை')} ({pending}{rejected ? ` · ${rejected} ✗` : ''})</button>
      <button className="ghost" style={{ background: '#fff', color: '#1b1f24', border: '1px solid #cdd2da' }} onClick={openVStock}>{T('Vehicle stock · trip detail', 'வாகன இருப்பு விவரம்')}</button>
      <button className="ghost" style={{ background: '#fff', color: '#1b1f24', border: '1px solid #cdd2da' }} onClick={openHistory}>{T('Last 7 days sales', 'கடந்த 7 நாட்கள் விற்பனை')}</button>
      <button className="ghost" style={{ background: '#fff', color: '#1b1f24', border: '1px solid #cdd2da' }} onClick={openProfile}>{T('My profile', 'என் விவரம்')}</button>
      {trip && <div className="card"><b>{T('Vehicle stock', 'வாகன இருப்பு')}</b>{b.stock.filter(s => s.location_id === trip.vehicle_location_id).map((s, i) => <div key={i} className="sub">{s.item}{s.batch_no ? ` [${s.batch_no}]` : ''}: {Number(s.qty)} {s.base_unit}</div>)}</div>}
      <button onClick={() => refresh()} disabled={!online} style={{ background: '#fff', color: '#1b1f24', border: '1px solid #cdd2da' }}>↻ Refresh</button>
      <button onClick={signOut} style={{ background: '#fff', color: '#b42318', border: '1px solid #cdd2da' }}>Sign out</button></>}

    {view === 'history' && <><Bar title={T('Last 7 days', 'கடந்த 7 நாட்கள்')} back="home" />
      {!hist ? <p className="sub">Loading…</p> : !hist.length ? <div className="card">No sales in the last 7 days.</div> : (() => {
        const days = new Map<string, any[]>(); hist.forEach(i => { const d = String(i.invoice_date).slice(0, 10); days.set(d, [...(days.get(d) ?? []), i]); });
        return [...days.entries()].map(([d, list]) => <div key={d} className="card"><b>{d}</b> <span className="sub">· {list.filter(i => i.status === 'POSTED').length} bills · {rs(paise(list.filter(i => i.status === 'POSTED').reduce((a, i) => a + Number(i.grand_total), 0)))}</span>
          {list.map((i: any) => <div key={i.id} className="sub">{i.invoice_no ?? i.provisional_no} · {i.customer} · {rs(paise(i.grand_total))} · {i.status === 'CANCELLED' ? 'cancelled' : i.payment_status.toLowerCase()}</div>)}</div>); })()}</>}

    {view === 'vstock' && <><Bar title={T('Vehicle stock', 'வாகன இருப்பு')} back="home" />
      {!trip ? <div className="card">No trip.</div> : !vst ? <p className="sub">Loading…</p> : !vst.length ? <div className="card">Nothing has been loaded for {trip.trip_no} yet.</div> :
        vst.map(r => <div key={r.item} className="card"><b>{r.item}</b> <span className="sub">({r.unit})</span>
          <div className="sub">Loaded {num3(r.loaded)} · Sold {num3(r.sold)} · Returned by shops {num3(r.returned_by_customers)} · Unloaded {num3(r.unloaded)}{Number(r.lost) > 0 ? ` · Lost ${num3(r.lost)}` : ''}</div>
          <div>{T('On vehicle now', 'வாகனத்தில்')}: <b>{num3(r.closing)}</b></div></div>)}
      <p className="sub">Closing = loaded − sold + returned by shops − unloaded − lost.</p></>}

    {view === 'profile' && <><Bar title={T('My profile', 'என் விவரம்')} back="home" />
      <div className="card"><b>{prof?.name ?? '…'}</b><div className="sub">{prof?.phone ?? ''} · driver</div></div>
      <form className="card" onSubmit={changePw}><b>Change password</b>
        <input type="password" autoComplete="current-password" placeholder="Current password" value={pw.currentPassword} onChange={e => setPw({ ...pw, currentPassword: e.target.value })} required />
        <input type="password" autoComplete="new-password" minLength={10} placeholder="New password (10+ characters)" value={pw.newPassword} onChange={e => setPw({ ...pw, newPassword: e.target.value })} required />
        <input type="password" autoComplete="new-password" placeholder="New password again" value={pw.again} onChange={e => setPw({ ...pw, again: e.target.value })} required />
        <button>Change password</button><p className="sub">You will be signed out and must sign in again.</p></form></>}

    {view === 'areas' && <><Bar title={T('Areas', 'பகுதிகள்')} back="home" />
      {areaList.map((a, i) => { const s2 = areaStats(a.id); return <button key={a.id} className="tile" onClick={() => { setAreaF(a.id); setSearch(''); setView('customers'); }}>
        <b>{i + 1}. {a.name}</b><span style={{ float: 'right' }} className={s2.done === s2.shops && s2.shops > 0 ? '' : 'sub'}>{s2.done === s2.shops && s2.shops > 0 ? '✓ ' : ''}{s2.done}/{s2.shops} {T('shops', 'கடைகள்')}</span></button>; })}
      {!areaList.length && <p className="sub">No areas on this trip.</p>}</>}

    {view === 'customers' && <><Bar title={areaList.find(a => a.id === areaF)?.name ?? T('Customers', 'வாடிக்கையாளர்கள்')} back={areaF ? 'areas' : 'home'} />
      <input placeholder="Search shop" value={search} onChange={e => setSearch(e.target.value)} />
      {customers.map(c => <button key={c.id} className="tile" onClick={() => { setCust(c); setView('customer'); }}><b>{c.name}</b>{c.name_ta && <span style={{ marginLeft: 6, color: '#667085' }}>{c.name_ta}</span>}{visitedIds.has(c.id) && <span style={{ marginLeft: 6 }}>✓</span>}{outstandingNow(b, q, c.id, c.outstanding) > 0 && <span className="low" style={{ float: 'right' }}>{rs(paise(outstandingNow(b, q, c.id, c.outstanding)))}</span>}<div className="sub">{c.type.toLowerCase()} · {c.phone ?? ''}</div></button>)}
      {!customers.length && <p className="sub">No shops found.</p>}</>}

    {view === 'customer' && cust && <><Bar title={cust.name} back="customers" />
      <div className="card">{T('Outstanding', 'நிலுவை')}: <b className={outstandingNow(b, q, cust.id, cust.outstanding) > 0 ? 'low' : ''}>{rs(paise(outstandingNow(b, q, cust.id, cust.outstanding)))}</b>{Number(cust.credit_limit) > 0 && <div className="sub">Credit limit {rs(paise(cust.credit_limit))}</div>}</div>
      <button onClick={() => { setCart({}); setView('sale'); }}>{T('New sale', 'புதிய விற்பனை')}</button>
      <button onClick={openReturn} style={{ background: '#fff', color: '#1b1f24', border: '1px solid #cdd2da' }}>{T('Return goods', 'பொருள் திரும்ப')}</button>
      <div className="card"><b>{T('Collect payment', 'பணம் வசூல்')}</b><input inputMode="decimal" placeholder="₹" value={payOnly.amount} onChange={e => setPayOnly({ ...payOnly, amount: e.target.value })} />
        <select value={payOnly.mode} onChange={e => setPayOnly({ ...payOnly, mode: e.target.value })}><option>CASH</option><option>UPI</option><option>BANK</option></select><button onClick={submitPayment} disabled={!(Number(payOnly.amount) > 0)}>Save payment</button></div></>}

    {view === 'return' && cust && <><Bar title={`${T('Return', 'திரும்ப')} · ${cust.name}`} back="customer" />
      {!retInv && <>{retInvs.map(i => <button key={i.id} className="tile" onClick={() => pickInvoice(i.id)}><b>{i.invoice_no ?? i.provisional_no}</b><div className="sub">{rs(paise(i.grand_total))}</div></button>)}
        {!retInvs.length && <p className="sub">No recent invoices for this customer. Returns are made against an invoice.</p>}</>}
      {retInv && <><div className="card"><b>{retInv.invoice_no}</b><select value={retType} onChange={e => setRetType(e.target.value)}>{['DAMAGED', 'EXPIRED', 'UNSOLD', 'OTHER'].map(t => <option key={t}>{t}</option>)}</select></div>
        {retInv.lines.map((l: any) => <div key={l.id} className="card"><b>{l.item}</b> · {l.pack}<div className="sub">Sold {Number(l.qty_entered)}</div><input inputMode="decimal" placeholder="Return qty" value={retQty[l.id] ?? ''} onChange={e => setRetQty({ ...retQty, [l.id]: e.target.value })} /></div>)}
        <button onClick={submitReturn}>{T('Submit return', 'சமர்ப்பி')}</button><p className="sub">The manager inspects the goods and decides the credit.</p></>}</>}

    {view === 'summary' && <><Bar title={T('Today’s collection', 'இன்றைய வசூல்')} back="home" />
      {!summary ? <p className="sub">Loading…</p> : <div className="card"><div>Sales: <b>{rs(paise(summary.sales.total))}</b> ({summary.sales.invoices} invoices)</div>
        <div>Cash: <b>{rs(paise(summary.collected.cash))}</b></div><div>UPI: {rs(paise(summary.collected.upi))}</div><div>Bank: {rs(paise(summary.collected.bank))}</div>
        <div className="sub">{summary.settlement ? `Settled with office: handed ${rs(paise(summary.settlement.cash_handed))}` : 'Not yet settled with the office — hand your cash to the manager.'}</div></div>}</>}

    {view === 'sale' && cust && <><Bar title={`${T('Sale', 'விற்பனை')} · ${cust.name}`} back="customer" />
      {packs.map(p => { const avail = itemAvail(p); const v = cart[p.pack_id] ?? ''; const step = (d: number) => setCart({ ...cart, [p.pack_id]: String(Math.max(0, Number(v || 0) + d)) });
        return <div key={p.pack_id} className="card" style={{ opacity: avail <= 0 ? .45 : 1 }}><b>{p.item_name}</b> · {p.pack_name}<div className="sub">{rs(priceOf(p))} · {T('left', 'இருப்பு')} {Number(avail.toFixed(3))} {p.base_unit}</div>
          {p.is_loose ? <input inputMode="decimal" placeholder={p.base_unit} value={v} onChange={e => setCart({ ...cart, [p.pack_id]: e.target.value })} />
            : <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><button onClick={() => step(-1)}>−</button>
                <input inputMode="numeric" aria-label={`Quantity of ${p.item_name}`} style={{ width: 80, textAlign: 'center', fontSize: 22, fontWeight: 700 }} placeholder="0" value={v}
                  onChange={e => setCart({ ...cart, [p.pack_id]: e.target.value.replace(/\D/g, '') })} />
                <button onClick={() => step(1)} disabled={avail <= 0}>+</button></div>}</div>; })}
      {!packs.length && <div className="card">{T('Nothing is loaded on the vehicle.', 'வாகனத்தில் பொருள் இல்லை.')}</div>}
      <div className="tot"><div style={{ display: 'flex', justifyContent: 'space-between' }}><span>{T('Total', 'மொத்தம்')}</span><b style={{ fontSize: 22 }}>{rs(total)}</b></div>
        {overStock && <div className="err">Not enough {overStock.p.item_name} on the vehicle</div>}
        {cartLines.length > 0 && !overStock && <><div className="sub" style={{ marginTop: 6 }}>{T('How was it paid?', 'எப்படி செலுத்தினார்?')}</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            {([['PAID_CASH', 'Paid · Cash', 'செலுத்தினார்'], ['PAID_UPI', 'Paid · UPI', 'UPI'], ['PARTIAL', 'Partly paid', 'பகுதி'], ['UNPAID', 'Unpaid', 'நிலுவை']] as const).map(([k, en, ta]) =>
              <button key={k} onClick={() => setSt(k)} style={st === k ? undefined : { background: '#fff', color: '#1b1f24', border: '1px solid #cdd2da' }}>{T(en, ta)}</button>)}</div>
          {st === 'PARTIAL' && <><input inputMode="decimal" placeholder={`${T('Amount paid now', 'இப்போது செலுத்தியது')} ₹`} value={pay.amount} onChange={e => setPay({ ...pay, amount: e.target.value })} />
            <select value={pay.mode} onChange={e => setPay({ ...pay, mode: e.target.value })}><option value="CASH">Cash</option><option value="UPI">UPI</option><option value="BANK">Bank</option></select></>}
          {st && <div className="sub">{T('Paid now', 'செலுத்தியது')}: <b>{rs(paidNow)}</b> · {T('Balance on credit', 'நிலுவை')}: <b className={total - paidNow > 0 ? 'low' : ''}>{rs(Math.max(0, total - paidNow))}</b>{paidNow > 0 ? ` · ${payMode}` : ''}</div>}
          <button onClick={submitSale} disabled={!st}>{T('Submit', 'சமர்ப்பி')}</button></>}</div></>}


    {view === 'report' && <><Bar title={T('Day report', 'இன்றைய அறிக்கை')} back="home" />
      {!report ? <p className="sub">Loading…</p> : <>
        <div className="card"><div>{T('Billed today', 'இன்றைய விற்பனை')}: <b>{rs(paise(report.totals.billed))}</b> ({report.invoices.length})</div>
          <div>{T('Collected', 'வசூல்')}: <b>{rs(paise(report.totals.collected))}</b></div>
          <div className="sub">Cash {rs(paise(report.totals.cash))} · UPI {rs(paise(report.totals.upi))} · Bank {rs(paise(report.totals.bank))}</div>
          <div>{T('Cash you must hand over', 'ஒப்படைக்க வேண்டிய பணம்')}: <b>{rs(paise(report.expectedCash))}</b></div>
          <div>{T('Pending at these shops', 'நிலுவை')}: <b className={Number(report.totals.pendingAllShops) > 0 ? 'low' : ''}>{rs(paise(report.totals.pendingAllShops))}</b></div>
          {report.returns > 0 && <div className="sub">Returns recorded: {report.returns}</div>}</div>
        {report.shops.length === 0 && <div className="card">No sales yet today.</div>}
        {report.shops.map((sh: any) => { const bill = Number(sh.billed), col = Number(sh.collected), pend = Number(sh.pending); const label = pend <= 0 ? 'CLEAR' : col <= 0 && bill > 0 ? 'UNPAID' : 'PENDING';
          return <div key={sh.customer_id} className="card"><b>{sh.name}</b> <span className="pill">{label}</span>
            <div className="sub">Billed {rs(paise(sh.billed))} · Paid {rs(paise(sh.collected))}{Number(sh.upi) > 0 ? ` (UPI ${rs(paise(sh.upi))})` : ''}</div>
            <div>{T('Pending', 'நிலுவை')}: <b className={pend > 0 ? 'low' : ''}>{rs(paise(sh.pending))}</b></div></div>; })}
        {report.invoices.length > 0 && <div className="card"><b>{T('Bills', 'பில்கள்')}</b>{report.invoices.map((i: any, k: number) => <div key={k} className="sub">{i.invoice_no ?? i.provisional_no} · {i.customer} · {rs(paise(i.total))} · {i.payment_status}</div>)}</div>}
        {report.count ? <div className="card"><b>✓ {T('Cash count submitted', 'பணம் எண்ணப்பட்டது')}</b><div>{rs(paise(report.count.counted_total))} · {Number(report.count.difference) === 0 ? 'matches' : `${Number(report.count.difference) < 0 ? 'short' : 'excess'} ${rs(Math.abs(paise(report.count.difference)))}`}</div>
            <div className="sub">{Object.entries(report.count.denominations as Record<string, number>).sort((a, b) => Number(b[0]) - Number(a[0])).map(([d, n]) => `₹${d} × ${n}`).join(' · ')}</div></div>
          : trip && trip.status !== 'ASSIGNED' && trip.status !== 'STOCK_LOADED' && <button onClick={openEndTrip} style={{ background: '#b4232c' }}>{T('End trip · count cash', 'பயணம் முடி · பணம் எண்ணு')}</button>}
        {report.settlement && <div className="sub">Office received ₹{report.settlement.cash_handed}</div>}</>}</>}

    {view === 'endtrip' && <><Bar title={T('End trip · cash count', 'பணம் எண்ணு')} back="home" />
      {!report ? <p className="sub">Loading…</p> : report.count ? <div className="card">Already submitted today. <button onClick={() => setView('report')}>View</button></div> : <>
        <div className="card"><div>{T('Expected cash', 'எதிர்பார்க்கும் பணம்')}: <b>{rs(paise(report.expectedCash))}</b></div><div className="sub">Cash collected today from all shops. UPI and bank are not counted here.</div></div>
        {DENOMS.map(d => <div key={d} className="card" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <b style={{ width: 70, fontSize: 18 }}>₹{d}</b><span className="sub">{d >= 20 ? 'notes' : 'notes / coins'}</span>
          <input style={{ flex: 1 }} inputMode="numeric" placeholder="0" value={cnt[d] ?? ''} onChange={e => setCnt({ ...cnt, [d]: e.target.value.replace(/\D/g, '') })} aria-label={`Number of ₹${d}`} />
          <span style={{ width: 90, textAlign: 'right' }}>{rs(d * 100 * Math.floor(Number(cnt[d] || 0)))}</span></div>)}
        <div className="tot"><div style={{ display: 'flex', justifyContent: 'space-between' }}><span>{T('Counted', 'எண்ணியது')}</span><b style={{ fontSize: 22 }}>{rs(counted * 100)}</b></div>
          {(() => { const diff = Math.round((counted - Number(report.expectedCash)) * 100) / 100; return <div className={diff === 0 ? 'ok' : 'err'}>{diff === 0 ? '✓ Matches expected cash' : diff < 0 ? `Short by ${rs(Math.abs(diff) * 100)}` : `Excess ${rs(diff * 100)}`}</div>; })()}
          {Math.abs(counted - Number(report.expectedCash)) > 0.001 && <textarea placeholder="Why is it different? (required)" value={cntNote} onChange={e => setCntNote(e.target.value)} />}
          <button onClick={submitCount} disabled={!online}>{T('Submit count', 'சமர்ப்பி')}</button></div></>}</>}

    {view === 'receipt' && receipt && <><Bar title="Receipt" back="home" />
      <div className="card"><h3 style={{ marginTop: 0 }}>{receipt.invoiceNo ?? receipt.payload.provisionalNo ?? 'Payment'}</h3>
        <div className="sub">{receipt.status === 'SYNCED' ? '✓ Synced' : receipt.status === 'REJECTED' ? '✗ Rejected' : '⏳ Saved on phone — syncing'}</div>
        {receipt.status === 'REJECTED' && <div className="err">{receipt.error}</div>}
        <b>{receipt.customerName}</b>{(receipt.view ?? []).map((l, i) => <div key={i} style={{ display: 'flex', justifyContent: 'space-between' }}><span>{l.name} × {l.qty}</span><span>{rs(paise(l.amount))}</span></div>)}
        <hr /><div style={{ display: 'flex', justifyContent: 'space-between' }}><b>{receipt.kind === 'sale' ? 'Total' : 'Received'}</b><b>{rs(paise(receipt.total ?? 0))}</b></div>{receipt.kind === 'sale' && <div className="sub">{Number(receipt.paid ?? 0) >= Number(receipt.total) ? '✓ PAID' : Number(receipt.paid ?? 0) > 0 ? `PARTLY PAID · ${rs(paise(receipt.paid ?? 0))} paid, ${rs(paise(Number(receipt.total) - Number(receipt.paid ?? 0)))} due` : `UNPAID · ${rs(paise(receipt.total ?? 0))} due`}</div>}</div>
      <button className="noprint" onClick={() => window.print()}>🖨 Print</button>
      {receipt.invoiceId && <button className="noprint" onClick={async () => { try { const r = await api<any>(`/print/invoice/${receipt.invoiceId}?paper=58`); window.location.href = `intent:base64,${r.base64}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`; } catch (e) { setMsg(errText(e)); } }}>🖨 Thermal printer (RawBT)</button>}
      {cust?.phone && <a className="noprint" href={`https://wa.me/${(cust.phone as string).replace(/\D/g, '').replace(/^(\d{10})$/, '91$1')}?text=${encodeURIComponent(waText(receipt))}`} target="_blank" rel="noopener noreferrer"><button>WhatsApp</button></a>}
      <button className="noprint" onClick={() => setView('customers')}>{T('Next customer', 'அடுத்த வாடிக்கையாளர்')}</button></>}

    {view === 'queue' && <><Bar title={T('Queue', 'வரிசை')} back="home" />
      <button onClick={syncNow} disabled={!online || busy || !pending}>{busy ? 'Syncing…' : `${T('Sync now', 'ஒத்திசை')} (${pending})`}</button>
      {[...q].reverse().map(x => <div key={x.payload.clientTxnId} className="card"><b>{x.customerName}</b> · {x.kind} · {rs(paise(x.total ?? 0))}
        <div className="sub">{x.status === 'SYNCED' ? `✓ ${x.invoiceNo ?? ''}` : x.status === 'PENDING' ? '⏳ waiting' : `✗ ${x.error}`}</div>
        {x.status === 'REJECTED' && <><div className="sub">Tell the manager. Goods may already be delivered.</div><button onClick={() => persistQ(q.filter(y => y !== x))}>Dismiss</button></>}
        {x.status === 'SYNCED' && <button onClick={() => persistQ(q.filter(y => y !== x))}>Remove from list</button>}</div>)}
      {!q.length && <p className="sub">Nothing queued.</p>}</>}
  </>);
}
