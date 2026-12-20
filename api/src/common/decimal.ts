/** Exact 3-decimal arithmetic on quantity strings using integer thousandths (no floats). */
export const toMilli = (s: string): bigint => {
  const m = /^(-?)(\d+)(?:\.(\d{1,3}))?$/.exec(s);
  if (!m) throw new Error(`bad decimal ${s}`);
  const v = BigInt(m[2]) * 1000n + BigInt((m[3] ?? '').padEnd(3, '0'));
  return m[1] ? -v : v;
};
export const fromMilli = (n: bigint): string => {
  const neg = n < 0n; const a = neg ? -n : n;
  return `${neg ? '-' : ''}${a / 1000n}.${(a % 1000n).toString().padStart(3, '0')}`;
};
