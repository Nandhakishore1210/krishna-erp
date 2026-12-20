import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient, types } from 'pg';

// DATE (oid 1082) -> keep as 'YYYY-MM-DD'. Default parsing builds a local-time Date that shifts a day in IST on serialisation.
types.setTypeParser(1082, (v: string) => v);
import { cfg } from '../config';

export interface Ctx { userId: string; businessId: string; role: 'ADMIN' | 'MANAGER' | 'DRIVER'; permissions: string[]; cover?: { userId: string; name: string; endDate: string }[]; ip?: string; device?: string }

@Injectable()
export class Db implements OnModuleDestroy {
  readonly pool = new Pool({ connectionString: cfg.DATABASE_URL, max: 10, statement_timeout: 15000, idle_in_transaction_session_timeout: 30000 });

  /** One transaction; tenant + user are bound with SET LOCAL semantics so Row-Level Security applies. */
  async tx<T>(ctx: Ctx | null, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      if (ctx) await c.query(`SELECT set_config('app.business_id',$1,true), set_config('app.user_id',$2,true), set_config('app.role',$3,true)`, [ctx.businessId, ctx.userId, ctx.role]);
      const r = await fn(c);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally { c.release(); }
  }
  onModuleDestroy() { return this.pool.end(); }
}
