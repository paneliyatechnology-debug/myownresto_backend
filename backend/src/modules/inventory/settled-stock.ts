import type { EntityManager } from 'typeorm';
import type { OrderEntity } from '../orders/entities/order.entity';

// Called inside the payment transaction after locking the bill. Local-only
// recipes remain on their existing path. Never charge an uncounted ingredient.
export async function consumeSettledStock(manager: EntityManager, order: OrderEntity) {
  if (order.paymentMode === 'test' || order.status !== 'settled') return;
  await manager.query(`
    INSERT INTO stock_movements
      (tenant_id, outlet_id, ingredient_id, movement_type, delta_qty, reference_id, reason)
    SELECT i.tenant_id, i.outlet_id, i.id, 'sale_consumption',
      -SUM(oi.quantity * line.quantity), $3::uuid::text, 'POS sale ' || $4::text
    FROM order_items oi
    JOIN recipes r ON r.tenant_id=oi.tenant_id AND r.outlet_id=oi.outlet_id AND r.item_id=oi.item_id
    CROSS JOIN LATERAL jsonb_to_recordset(r.items)
      AS line("ingredientId" text, quantity numeric)
    JOIN ingredients i ON i.tenant_id=r.tenant_id AND i.outlet_id=r.outlet_id
      AND i.id::text=line."ingredientId" AND i.is_active
    WHERE oi.tenant_id=$1 AND oi.outlet_id=$2 AND oi.order_id=$3::uuid AND NOT oi.is_voided
      AND r.items->0->>'stockOnSettlement'='true' AND line.quantity>0 AND oi.quantity>0
      AND EXISTS (SELECT 1 FROM stock_movements m WHERE m.tenant_id=i.tenant_id
        AND m.outlet_id=i.outlet_id AND m.ingredient_id=i.id)
      AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.tenant_id=i.tenant_id
        AND m.outlet_id=i.outlet_id AND m.ingredient_id=i.id AND m.reference_id=$3::uuid::text
        AND m.movement_type='sale_consumption')
    GROUP BY i.tenant_id, i.outlet_id, i.id
  `, [order.tenantId, order.outletId, order.id, order.orderNumber]);
}
