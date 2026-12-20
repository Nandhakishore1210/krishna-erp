import { PoolClient } from 'pg';
import { Ctx } from '../db/db.service';

export async function audit(c: PoolClient, ctx: Ctx, action: string, table: string, recordId: string | null, oldData: unknown, newData: unknown) {
  await c.query(
    `INSERT INTO audit_logs (business_id,user_id,action,table_name,record_id,old_data,new_data,device,ip,acting_for) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [ctx.businessId, ctx.userId, action, table, recordId, oldData ? JSON.stringify(oldData) : null, newData ? JSON.stringify(newData) : null, ctx.device ?? null, ctx.ip ?? null, ctx.cover?.length ? ctx.cover.map(x => x.userId) : null]);
}
