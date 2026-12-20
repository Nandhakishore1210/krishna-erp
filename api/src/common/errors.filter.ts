import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';

/** Maps any error to a safe { status, body }. Never leaks SQL, schema or stack traces. */
export function toSafeError(e: any): { status: number; body: any; internal: boolean } {
  if (e instanceof HttpException) {
    const b = e.getResponse();
    return { status: e.getStatus(), body: typeof b === 'string' ? { message: b } : b, internal: false };
  }
  const m = (status: number, message: string) => ({ status, body: { message }, internal: false });
  switch (e?.code) {
    case '23505': return m(409, 'A record with the same unique value already exists');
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
