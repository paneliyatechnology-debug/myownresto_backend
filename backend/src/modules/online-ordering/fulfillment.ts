import type { DataSource, EntityManager } from 'typeorm';
import type { OnlineOrderEntity } from './online-ordering.module';

export function kitchenProgress(status: string, paid: boolean, tickets: string[]) {
  if (!tickets.length || ['rejected','cancelled','completed','awaiting_payment','payment_failed'].includes(status)) return status;
  if (tickets.every(t => t === 'served') && paid) return 'completed';
  if (tickets.every(t => t === 'ready' || t === 'served')) return 'ready';
  return 'preparing';
}

// A cashier and a kitchen station can update the same order independently.
export async function progress(db: DataSource | EntityManager, orders: OnlineOrderEntity[]) {
  const rows = await db.query(`
    SELECT o.id, b.status, b.total_paise, b.paid_paise, b.table_id, t.code,
      ARRAY(SELECT k.status FROM kots k WHERE k.tenant_id=o.tenant_id AND k.outlet_id=o.outlet_id
        AND k.order_id=o.order_id AND NOT k.is_void_kot) AS tickets
    FROM online_orders o JOIN orders b ON b.id=o.order_id AND b.outlet_id=o.outlet_id AND b.tenant_id=o.tenant_id
    LEFT JOIN tables t ON t.id=b.table_id AND t.outlet_id=b.outlet_id
    WHERE o.tenant_id=$1 AND o.id=ANY($2::uuid[])`, [orders[0].tenantId, orders.map(o=>o.id)]);
  const byId = new Map(orders.map(o=>[o.id,o]));
  for (const row of rows) {
    const o = byId.get(row.id);
    if (!o) continue;
    const paid = row.status === 'settled' || (row.total_paise > 0 && row.paid_paise >= row.total_paise);
    if (paid && o.paymentMethod !== 'online_gateway') o.paymentStatus = 'confirmed';
    if (o.orderType === 'dine_in') o.tableCode = row.code || null;
    if (row.status === 'void' && o.onlineStatus !== 'rejected') o.onlineStatus = 'cancelled';
    o.onlineStatus = kitchenProgress(o.onlineStatus, paid, row.tickets);
    o.served = row.tickets.length > 0 && row.tickets.every((s:string)=>s==='served');
  }
}
