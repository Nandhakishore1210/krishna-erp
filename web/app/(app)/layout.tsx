'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, logout } from '@/lib/api';
import { Me, MeCtx } from '@/lib/me';

const nav = [['/dashboard', 'Dashboard'], ['/billing', 'Quick Billing'], ['/invoices', 'Invoices'], ['/customers', 'Customers'], ['/outstanding', 'Outstanding'], ['/trips', 'Trips'], ['/approvals', 'Price Approvals'], ['/items', 'Products'], ['/stock', 'Inventory'], ['/purchases', 'Purchases'], ['/transfers', 'Transfers']];
const WA = process.env.NEXT_PUBLIC_FEATURE_WHATSAPP === 'true';   // WhatsApp is switched off until the Meta account is ready
const userNav = ['/users', 'Users'], coverNav = ['/cover', 'Absence cover'], accountNav = ['/account', 'My account'];

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const [me, setMe] = useState<Me | null>(null); const path = usePathname(); const r = useRouter();
  useEffect(() => { api<Me>('/auth/me').then(m => m.role === 'DRIVER' ? r.replace('/driver') : setMe(m)).catch(() => r.replace('/login')); }, [r]);
  if (!me) return <p style={{ padding: 24 }}>Loading…</p>;
  const can = (p: string) => me.role === 'ADMIN' || me.permissions.includes(p);
  return (
    <MeCtx.Provider value={me}><div className="shell">
      <nav className="side"><div className="brandbox"><img src="/logo.png" alt="" /><b>Krishna Food Products</b></div>
        {[...nav, ...(can('returns.inspect') ? [['/returns', 'Returns']] : []), ...(can('production.manage') ? [['/production', 'Production']] : []), ...(can('cash.settle') ? [['/settlements', 'Cash settlement']] : []), ...(can('stock.adjust') ? [['/expiry', 'Expiry']] : []), ...(can('expenses.manage') ? [['/expenses', 'Expenses']] : []), ...(can('attendance.manage') ? [['/attendance', 'Attendance']] : []), ...(me.role === 'ADMIN' ? [['/staff', 'Staff & advances'], ['/payroll', 'Payroll'], ['/business', 'Business details']] : []), ...(can('reports.export') ? [['/downloads', 'Reports & downloads']] : []), ...(can('reports.view') ? [['/reports', 'Profit & loss']] : []), ...(WA && can('messages.send') ? [['/messages', 'WhatsApp']] : []), ...(can('masters.manage') ? [['/areas', 'Areas'], ['/vehicles', 'Vehicles']] : []), ...(can('data.import') ? [['/import', 'Import']] : []), ...(me.role === 'ADMIN' || me.permissions.includes('users.manage') ? [userNav] : []), coverNav, accountNav].map(([h, l]) => <Link key={h} href={h} className={path === h ? 'on' : ''}>{l}</Link>)}
        <a href="#" onClick={async e => { e.preventDefault(); await logout(); r.replace('/login'); }}>Sign out</a>
      </nav>
      <main className="main">{me.cover?.length ? <div className="okmsg" role="status">Covering for {me.cover.map(c => `${c.name} (until ${c.endDate})`).join(', ')}. Your actions are recorded as noted by you on their behalf.</div> : null}{children}</main>
    </div></MeCtx.Provider>
  );
}
