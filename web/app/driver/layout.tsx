import type { Metadata, Viewport } from 'next';
export const metadata: Metadata = { title: 'Krishna Food Products', manifest: '/manifest.json', robots: { index: false, follow: false } };
export const viewport: Viewport = { themeColor: '#3b2b96', width: 'device-width', initialScale: 1 };
export default function DriverLayout({ children }: { children: React.ReactNode }) {
  return <div className="drv">{children}
    <style>{`.drv{max-width:520px;margin:0 auto;padding:12px 12px 80px} .drv button{min-height:48px;font-size:17px;width:100%;margin-top:8px} .drv input,.drv select{min-height:46px;font-size:17px}
    .drv .tile{display:block;text-align:left;background:#fff;color:#1b1f24;border:1px solid #e4e7ec;margin-top:8px} .drv .bar{position:sticky;top:0;background:#3b2b96;color:#fff;margin:-12px -12px 12px;padding:10px 12px;display:flex;justify-content:space-between;align-items:center}
    .drv .bar button{width:auto;min-height:36px;margin:0;font-size:14px;background:#1e1654} .drv .sub{color:#667085;font-size:13px} .drv .tot{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid #e4e7ec;padding:10px 14px;max-width:520px;margin:0 auto}
    @media print{.drv .noprint,.drv .bar{display:none!important}}`}</style></div>;
}
