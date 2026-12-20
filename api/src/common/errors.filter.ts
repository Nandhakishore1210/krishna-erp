import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';

/** Maps any error to a safe { status, body }. Never leaks SQL, schema or stack traces. */
const DUPLICATE: Record<string, string> = {
  items_name_norm_uq: 'A product with this name already exists', items_business_id_name_key: 'A product with this name already exists',
  item_packs_name_norm_uq: 'This product already has a pack with that name', item_packs_item_id_name_key: 'This product already has a pack with that name',
  item_packs_sku_uq: 'Another pack already uses this SKU code', item_packs_barcode_uq: 'Another pack already uses this barcode',
  vendors_name_norm_uq: 'A vendor with this name already exists', vendors_business_id_name_key: 'A vendor with this name already exists',
  vendors_phone_uq: 'Another vendor already has this phone number', vendors_gstin_uq: 'Another vendor already has this GSTIN',
  customers_name_area_uq: 'A customer with this name already exists in this area', customers_business_id_phone_key: 'Another customer already has this phone number',
  vehicles_reg_norm_uq: 'A vehicle with this registration number already exists', vehicles_business_id_reg_no_key: 'A vehicle with this registration number already exists',
  areas_name_norm_uq: 'An area with this name already exists', areas_business_id_name_key: 'An area with this name already exists',
  locations_name_norm_uq: 'A location with this name already exists', locations_business_id_name_key: 'A location with this name already exists',
  expense_cat_name_norm_uq: 'An expense category with this name already exists', expense_categories_business_id_name_key: 'An expense category with this name already exists',
  employees_name_norm_uq: 'A staff member with this name already exists', employees_phone_uq: 'Another staff member already has this phone number',
  users_business_id_phone_key: 'Another login already uses this phone number',
};
export function toSafeError(e: any): { status: number; body: any; internal: boolean } {
  if (e instanceof HttpException) {
    const b = e.getResponse();
    return { status: e.getStatus(), body: typeof b === 'string' ? { message: b } : b, internal: false };
  }
  const m = (status: number, message: string) => ({ status, body: { message }, internal: false });
  switch (e?.code) {
    case '23505': return m(409, DUPLICATE[e.constraint ?? ''] ?? 'A record with the same unique value already exists');
    case '23514': return e.constraint === 'stock_never_negative' ? m(409, 'Insufficient stock for this movement')
      : e.constraint === 'paid_within_total' ? m(409, 'Payment would exceed the invoice total') : m(400, 'Value rejected by a data rule');
    case '23503': return m(400, 'Referenced record does not exist or is in use');
    case '23502': return m(400, 'A required value is missing');
    case '22P02': case '22003': return m(400, 'Invalid value format');
    case '55000': return m(409, 'Posted records cannot be edited or deleted; cancel or reverse them instead');
    case '42501': return m(403, 'Not permitted');
  }
  return { status: 500, body: { message: 'Internal server error' }, internal: true };
}

@Catch()
export class ErrorsFilter implements ExceptionFilter {
  private log = new Logger('Errors');
  catch(e: any, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    const r = toSafeError(e);
    if (r.internal) this.log.error(e?.stack ?? String(e));
    return res.status(r.status).json(r.body);
  }
}
