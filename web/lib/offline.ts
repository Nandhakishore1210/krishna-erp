// Offline store for the driver app. Trip data and the sync queue live in localStorage; every queued item carries a
// client-generated UUID, so replaying the queue (even several times) can never create a duplicate on the server.
export type Mode = 'CASH' | 'UPI' | 'BANK';
export interface QItem { kind: 'sale' | 'payment' | 'return'; payload: any; status: 'PENDING' | 'SYNCED' | 'REJECTED'; error?: string; invoiceNo?: string; invoiceId?: string; grandTotal?: string; customerName: string; createdAt: string; total?: string; view?: { name: string; qty: string; amount: string }[]; paid?: string; syncedAt?: string }
export interface Bundle { serverTime: string; trips: any[]; customers: any[]; stock: any[]; catalog: any[]; visited?: string[] }
const K = { bundle: 'erp.driver.bundle', queue: 'erp.driver.queue', seq: 'erp.driver.seq' };
const read = <T,>(k: string, d: T): T => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full: the in-memory state still works this session */ } };

export const loadBundle = () => read<Bundle | null>(K.bundle, null);
export const saveBundle = (b: Bundle) => write(K.bundle, b);
export const loadQueue = () => read<QItem[]>(K.queue, []);
export const saveQueue = (q: QItem[]) => write(K.queue, q);
export const nextProvisional = () => { const n = read<number>(K.seq, 0) + 1; write(K.seq, n); return `P-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${String(n).padStart(3, '0')}`; };
/** Wipe everything on sign-out: a shared phone must not keep another driver's customers. */
export const clearAll = () => { Object.values(K).forEach(k => localStorage.removeItem(k)); };

/** Queued work whose effect the downloaded trip data does not contain yet: still waiting, or synced after the data was fetched.
 *  Both timestamps are server clock, so a wrong phone clock cannot hide a sale. */
export const notInBundle = (b: Bundle, x: QItem) => x.status === 'PENDING' || (x.status === 'SYNCED' && !!x.syncedAt && x.syncedAt > b.serverTime);

/** Quantity of an item still available on the vehicle after sales not yet in the downloaded stock, in base units. Display only: the server enforces. */
export function availableBase(b: Bundle, q: QItem[], vehicleLoc: string, itemId: string, packs: any[]) {
  const have = b.stock.filter(s => s.location_id === vehicleLoc && s.item_id === itemId).reduce((a, s) => a + Number(s.qty), 0);
  const used = q.filter(x => x.kind === 'sale' && notInBundle(b, x)).flatMap(x => x.payload.lines).reduce((a: number, l: any) => {
    const p = packs.find(p => p.pack_id === l.packId); return p && p.item_id === itemId ? a + Number(l.qty) * Number(p.conversion_qty) : a; }, 0);
  return have - used;
}

/** What a shop owes, including bills and payments taken on this phone that the downloaded figure does not include yet. */
export function outstandingNow(b: Bundle, q: QItem[], customerId: string, serverValue: string | number) {
  let v = Number(serverValue);
  for (const x of q) if (x.payload.customerId === customerId && notInBundle(b, x)) {
    if (x.kind === 'sale') v += Number(x.total ?? 0) - Number(x.paid ?? 0); else if (x.kind === 'payment') v -= Number(x.total ?? 0);
  }
  return v;
}
