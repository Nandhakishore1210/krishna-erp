import { z, ZodSchema } from 'zod';
import { BadRequestException, PipeTransform } from '@nestjs/common';

export class ZodPipe implements PipeTransform {
  constructor(private schema: ZodSchema) {}
  transform(value: unknown) {
    const r = this.schema.safeParse(value);
    if (!r.success) {
      throw new BadRequestException({ message: 'Validation failed', issues: r.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })) });
    }
    return r.data;
  }
}
// Money / quantity travel as decimal strings, never floats.
const dec = (maxInt: number, scale: number) =>
  z.union([z.string(), z.number()]).transform(String)
    .refine(v => new RegExp('^-?[0-9]{1,' + maxInt + '}(\\.[0-9]{1,' + scale + '})?$').test(v), `must be a decimal with at most ${scale} places`);
export const qty = dec(11, 3);
export const money = dec(12, 2);
export const rate = dec(10, 4);
export const nonNegQty = qty.refine(v => Number(v) >= 0, 'must be 0 or more');
export const posQty = qty.refine(v => Number(v) > 0, 'must be greater than 0');
export const posMoney = money.refine(v => Number(v) > 0, 'must be greater than 0');
export const nonNegMoney = money.refine(v => Number(v) >= 0, 'must be 0 or more');
export const nonNegRate = rate.refine(v => Number(v) >= 0, 'must be 0 or more');
export const uuid = z.string().uuid();
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
export const text = (max = 200) => z.string().trim().min(1).max(max);
export { z };
