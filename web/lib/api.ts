const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
// Access token lives only in memory (not localStorage) so injected scripts cannot read a long-lived credential.
// The refresh token is an httpOnly cookie managed by the API.
let token: string | null = null;
let refreshing: Promise<boolean> | null = null;

export class ApiError extends Error { constructor(public status: number, message: string, public issues?: { path: string; message: string }[]) { super(message); } }

export async function refresh(): Promise<boolean> {
  refreshing ??= fetch(`${API}/auth/refresh`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    .then(async r => { if (!r.ok) { token = null; return false; } token = (await r.json()).accessToken; return true; })
    .catch(() => false).finally(() => { refreshing = null; });
  return refreshing;
}
export async function login(phone: string, password: string) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, password }) });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, r.status === 429 ? 'Too many attempts. Please wait a minute.' : b.message ?? 'Login failed');
  token = b.accessToken;
}
export async function logout() {
  await fetch(`${API}/auth/logout`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => undefined);
  token = null;
}
export async function api<T = any>(path: string, init: { method?: string; body?: unknown } = {}, retry = true): Promise<T> {
  if (!token && !(await refresh())) throw new ApiError(401, 'Not signed in');
  const r = await fetch(`${API}${path}`, { method: init.method ?? 'GET', credentials: 'include',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  if (r.status === 401 && retry) { token = null; return api<T>(path, init, false); }
  if (r.status === 204) return undefined as T;
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, b.message ?? 'Request failed', b.issues);
  return b as T;
}
export const errText = (e: unknown) => e instanceof ApiError ? (e.issues?.length ? e.issues.map(i => `${i.path}: ${i.message}`).join('; ') : e.message) : 'Something went wrong';
export const inr = (v: string | number | null | undefined) => v == null ? '' : Number(v).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
export const num = (v: string | number) => Number(v).toLocaleString('en-IN', { maximumFractionDigits: 3 });
