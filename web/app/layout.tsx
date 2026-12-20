import './globals.css';
export const metadata = { title: 'Krishna Food Products', icons: { icon: '/icon.png', apple: '/icon-192.png' }, manifest: '/manifest.json', robots: { index: false, follow: false } };
export default function Root({ children }: { children: React.ReactNode }) { return <html lang="en"><body>{children}</body></html>; }
