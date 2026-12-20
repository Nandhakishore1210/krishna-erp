export type CsvCol = { key: string; label: string; money?: boolean };

const cell = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
/** Excel-friendly CSV (UTF-8 with BOM so Tamil names open correctly). Money columns are plain numbers so Excel can total them; their headers carry the ₹ sign. */
export function toCsv(cols: CsvCol[], rows: Record<string, unknown>[], totals?: Record<string, unknown>) {
  const head = cols.map(c => cell(c.money ? `${c.label} (₹)` : c.label)).join(',');
  const body = rows.map(r => cols.map(c => cell(r[c.key])).join(','));
  if (totals && Object.keys(totals).length) body.push(cols.map((c, i) => cell(i === 0 ? 'TOTAL' : totals[c.key] ?? '')).join(','));
  return '﻿' + [head, ...body].join('\r\n');
}
export function downloadFile(name: string, text: string, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type })); const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
}
export const downloadCsv = (name: string, cols: CsvCol[], rows: Record<string, unknown>[], totals?: Record<string, unknown>) => downloadFile(name.endsWith('.csv') ? name : `${name}.csv`, toCsv(cols, rows, totals));
