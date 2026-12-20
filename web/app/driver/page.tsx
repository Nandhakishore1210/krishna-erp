'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError, errText, logout } from '@/lib/api';
import { Bundle, QItem, availableBase, clearAll, loadBundle, loadQueue, nextProvisional, saveBundle, saveQueue } from '@/lib/offline';

const T = (en: string, ta: string) => `${en} · ${ta}`;
const rs = (paise: number) => (paise / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
const paise = (s: string | number) => Math.round(Number(s) * 100);
type View = 'home' | 'customers' | 'customer' | 'return' | 'summary' | 'sale' | 'receipt' | 'queue';

export default function Driver() {
  const router = useRouter();
  const [b, setB] = useState<Bundle | null>(null); const [q, setQ] = useState<QItem[]>([]); const [online, setOnline] = useState(true);
  const [view, setView] = useState<View>('home'); const [msg, setMsg] = useState(''); const [needLogin, setNeedLogin] = useState(false); const [busy, setBusy] = useState(false);
  const [tripId, setTripId] = useState(''); const [areaF, setAreaF] = useState(''); const [search, setSearch] = useState(''); const [cust, setCust] = useState<any>(null);
  const [cart, setCart] = useState<Record<string, string>>({}); const [pay, setPay] = useState({ amount: '', mode: 'CASH' }); const [receipt, setReceipt] = useState<QItem | null>(null);
  const [payOnly, setPayOnly] = useState({ amount: '', mode: 'CASH' });
  const [retInvs, setRetInvs] = useState<any[]>([]); const [retInv, setRetInv] = useState<any>(null); const [retQty, setRetQty] = useState<Record<string, string>>({}); const [retType, setRetType] = useState('DAMAGED'); const [summary, setSummary] = useState<any>(null);
  const syncing = useRef(false);

  const persistQ = (n: QItem[]) => { setQ(n); saveQueue(n); };
  const refresh = useCallback(async () => {
    try { const d = await api<Bundle>('/driver/today'); setB(d); saveBundle(d); setNeedLogin(false); return d; }
    catch (e) { if (e instanceof ApiError && e.status === 401) setNeedLogin(true); return null; }
  }, []);

  const syncNow = useCallback(async () => {
    if (syncing.current) return; const queue = loadQueue(); const pending = queue.filter(x => x.status === 'PENDING'); if (!pending.length) return;
    syncing.current = true; setBusy(true);
    try {
      const r = await api<{ results: any[] }>('/driver/sync', { method: 'POST', body: { sales: pending.filter(x => x.kind === 'sale').map(x => x.payload), payments: pending.filter(x => x.kind === 'payment').map(x => x.payload), returns: pending.filter(x => x.kind === 'return').map(x => x.payload) } });
      const next = queue.map(x => { const res = r.results.find(y => y.clientTxnId === x.payload.clientTxnId); if (!res || x.status !== 'PENDING') return x;
        if (res.status === 'OK' || res.status === 'DUPLICATE') return { ...x, status: 'SYNCED' as const, invoiceId: x.kind === 'sale' ? res.id : undefined, invoiceNo: res.invoiceNo ?? res.receiptNo ?? res.returnNo ?? res.return_no, grandTotal: res.grandTotal, error: undefined };
        return res.retry ? x : { ...x, status: 'REJECTED' as const, error: res.error }; });
      persistQ(next); setReceipt(cur => cur ? next.find(x => x.payload.clientTxnId === cur.payload.clientTxnId) ?? cur : cur);
      const rej = next.filter(x => x.status === 'REJECTED').length; setMsg(rej ? `${rej} item(s) were rejected — see Queue` : 'Synced ✓'); await refresh();
    } catch (e) { if (e instanceof ApiError && e.status === 401) setNeedLogin(true); else setMsg('No connection — saved on this phone, will sync later'); }
    finally { syncing.current = false; setBusy(false); }
  }, [refresh]);

  useEffect(() => {
    setB(loadBundle()); setQ(loadQueue()); setOnline(navigator.onLine);
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    const on = () => { setOnline(true); syncNow(); }; const off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    (async () => { if (navigator.onLine) { await syncNow(); await refresh(); } })();
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, [refresh, syncNow]);

  const trip = b?.trips.find(t => t.id === tripId) ?? b?.trips[0];
  useEffect(() => { if (trip && !tripId) setTripId(trip.id); }, [trip, tripId]);
  const live = trip && ['STARTED', 'IN_PROGRESS'].includes(trip.status);
  const areaIds = new Set((trip?.areas ?? []).map((a: any) => a.id));
  const customers = useMemo(() => (b?.customers ?? []).filter(c => areaIds.has(c.area_id) && (!areaF || c.area_id === areaF) && (!search || c.name.toLowerCase().includes(search.toLowerCase()) || (c.name_ta ?? '').includes(search) || (c.phone ?? '').includes(search))), [b, trip, areaF, search]); // eslint-disable-line
  const pending = q.filter(x => x.status === 'PENDING').length, rejected = q.filter(x => x.status === 'REJECTED').length;

  const packs = b?.catalog ?? [];
  const priceOf = (p: any) => paise((cust?.type === 'INDIVIDUAL' ? p.price_individual : p.price_shop) ?? 0);
  const cartLines = Object.entries(cart).filter(([, v]) => Number(v) > 0).map(([packId, qty]) => { const p = packs.find(x => x.pack_id === packId)!; return { p, qty, amount: Math.round(Number(qty) * 1000 * priceOf(p) / 1000) }; });
  const total = Math.round(cartLines.reduce((a, l) => a + l.amount, 0) / 100) * 100;   // server rounds the bill to the rupee
  const itemAvail = (p: any) => b && trip ? availableBase(b, q, trip.vehicle_location_id, p.item_id, packs) : 0;
  const overStock = cartLines.find(l => Number(l.qty) * Number(l.p.conversion_qty) > itemAvail(l.p) + 1e-9);

  function enqueue(item: Omit<QItem, 'status' | 'createdAt'>) {
    const it: QItem = { ...item, status: 'PENDING', createdAt: new Date().toISOString() }; persistQ([...loadQueue(), it]); setReceipt(it);
    if (navigator.onLine) syncNow(); else setMsg('Saved offline — it will sync automatically');
  }
  function submitSale() {
    if (!cust || !trip) return; const paid = paise(pay.amount || 0);
    if (paid > total) { setMsg('Payment is more than the bill'); return; }
    enqueue({ kind: 'sale', customerName: cust.name, total: String(total / 100), paid: String(paid / 100),
      view: cartLines.map(l => ({ name: `${l.p.item_name} (${l.p.pack_name})`, qty: l.qty, amount: String(l.amount / 100) })),
      payload: { clientTxnId: crypto.randomUUID(), provisionalNo: nextProvisional(), tripId: trip.id, customerId: cust.id, invoiceDate: new Date().toISOString(), offline: !navigator.onLine,
        lines: cartLines.map(l => ({ packId: l.p.pack_id, qty: l.qty })), payment: paid > 0 ? { amount: (paid / 100).toFixed(2), mode: pay.mode } : undefined } });
    setCart({}); setPay({ amount: '', mode: 'CASH' }); setView('receipt');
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
      {live && <button onClick={() => setView('customers')}>{T('Customers', 'வாடிக்கையாளர்கள்')}</button>}
      <button className="ghost" style={{ background: '#fff', color: '#1b1f24', border: '1px solid #cdd2da' }} onClick={openSummary}>{T('Today’s collection', 'இன்றைய வசூல்')}</button>
      <button className="ghost" style={{ background: '#fff', color: '#1b1f24', border: '1px solid #cdd2da' }} onClick={() => setView('queue')}>{T('Queue', 'வரிசை')} ({pending}{rejected ? ` · ${rejected} ✗` : ''})</button>
      {trip && <div className="card"><b>{T('Vehicle stock', 'வாகன இருப்பு')}</b>{b.stock.filter(s => s.location_id === trip.vehicle_location_id).map((s, i) => <div key={i} className="sub">{s.item}{s.batch_no ? ` [${s.batch_no}]` : ''}: {Number(s.qty)} {s.base_unit}</div>)}</div>}
      <button onClick={refresh} disabled={!online} style={{ background: '#fff', color: '#1b1f24', border: '1px solid #cdd2da' }}>↻ Refresh</button>
      <button onClick={signOut} style={{ background: '#fff', color: '#b42318', border: '1px solid #cdd2da' }}>Sign out</button></>}

    {view === 'customers' && <><Bar title={T('Customers', 'வாடிக்கையாளர்கள்')} back="home" />
      <input placeholder="Search" value={search} onChange={e => setSearch(e.target.value)} />
      <select value={areaF} onChange={e => setAreaF(e.target.value)}><option value="">All areas</option>{(trip?.areas ?? []).map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
      {customers.map(c => <button key={c.id} className="tile" onClick={() => { setCust(c); setView('customer'); }}><b>{c.name}</b>{c.name_ta && <span style={{ marginLeft: 6, color: '#667085' }}>{c.name_ta}</span>}{Number(c.outstanding) > 0 && <span className="low" style={{ float: 'right' }}>{rs(paise(c.outstanding))}</span>}<div className="sub">{c.type.toLowerCase()} · {c.phone ?? ''}</div></button>)}</>}

    {view === 'customer' && cust && <><Bar title={cust.name} back="customers" />
      <div className="card">{T('Outstanding', 'நிலுவை')}: <b className={Number(cust.outstanding) > 0 ? 'low' : ''}>{rs(paise(cust.outstanding))}</b>{Number(cust.credit_limit) > 0 && <div className="sub">Credit limit {rs(paise(cust.credit_limit))}</div>}</div>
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
            : <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><button onClick={() => step(-1)}>−</button><b style={{ minWidth: 40, textAlign: 'center', fontSize: 22 }}>{v || 0}</b><button onClick={() => step(1)} disabled={avail <= 0}>+</button></div>}</div>; })}
      <div className="tot"><div style={{ display: 'flex', justifyContent: 'space-between' }}><span>{T('Total', 'மொத்தம்')}</span><b style={{ fontSize: 22 }}>{rs(total)}</b></div>
        {overStock && <div className="err">Not enough {overStock.p.item_name} on the vehicle</div>}
        {cartLines.length > 0 && !overStock && <><input inputMode="decimal" placeholder={`${T('Paid now', 'செலுத்தியது')} ₹`} value={pay.amount} onChange={e => setPay({ ...pay, amount: e.target.value })} />
          <select value={pay.mode} onChange={e => setPay({ ...pay, mode: e.target.value })}><option>CASH</option><option>UPI</option><option>BANK</option></select>
          <button onClick={submitSale}>{T('Submit', 'சமர்ப்பி')}</button></>}</div></>}

    {view === 'receipt' && receipt && <><Bar title="Receipt" back="home" />
      <div className="card"><h3 style={{ marginTop: 0 }}>{receipt.invoiceNo ?? receipt.payload.provisionalNo ?? 'Payment'}</h3>
        <div className="sub">{receipt.status === 'SYNCED' ? '✓ Synced' : receipt.status === 'REJECTED' ? '✗ Rejected' : '⏳ Saved on phone — syncing'}</div>
        {receipt.status === 'REJECTED' && <div className="err">{receipt.error}</div>}
        <b>{receipt.customerName}</b>{(receipt.view ?? []).map((l, i) => <div key={i} style={{ display: 'flex', justifyContent: 'space-between' }}><span>{l.name} × {l.qty}</span><span>{rs(paise(l.amount))}</span></div>)}
        <hr /><div style={{ display: 'flex', justifyContent: 'space-between' }}><b>{receipt.kind === 'sale' ? 'Total' : 'Received'}</b><b>{rs(paise(receipt.total ?? 0))}</b></div>{receipt.paid && Number(receipt.paid) > 0 && <div className="sub">Paid {rs(paise(receipt.paid))}</div>}</div>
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
