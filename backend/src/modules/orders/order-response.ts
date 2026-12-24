import type { KotEntity } from '../kot/entities/kot.entity';
import type { AreaEntity } from './entities/area.entity';
import type { OrderActivityEntity } from './entities/order-activity.entity';
import type { OrderItemEntity } from './entities/order-item.entity';
import type { OrderEntity } from './entities/order.entity';
import type { TableEntity } from './entities/table.entity';

export const orderActivityFields = ['id', 'actorName', 'actorRole', 'action', 'summary', 'createdAt'] as const;
export const tableFields = ['id', 'areaId', 'code', 'name', 'capacity', 'status', 'activeOrderId', 'mergedIntoTableId'] as const;
export const itemFields = [
  'id', 'itemId', 'itemName', 'variantName', 'kitchenStation', 'quantity', 'unitPricePaise',
  'itemDiscountPaise', 'gstRate', 'gstMode', 'gstPaise', 'totalPaise', 'notes', 'kotSentQty',
  'isVoided', 'addedByName', 'updatedByName',
] as const;
export const billFields = [
  'id', 'orderNumber', 'orderType', 'tableId', 'status', 'paymentMode', 'guestCount',
  'discountType', 'discountValue', 'serviceChargeRate', 'subtotalPaise', 'discountPaise',
  'deliveryChargePaise', 'serviceChargePaise', 'gstPaise', 'cgstPaise', 'sgstPaise',
  'roundOffPaise', 'totalPaise', 'paidPaise', 'createdAt',
] as const;

export function pick<T, K extends keyof T>(row: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.map(key => [key, row[key]])) as Pick<T, K>;
}

export const areaView = (area: AreaEntity) => pick(area, ['id', 'name', 'sortOrder']);
export const tableView = (table: TableEntity) => pick(table, tableFields);
export const activityView = (activity: OrderActivityEntity) => pick(activity, orderActivityFields);
export const itemView = (item: OrderItemEntity) => pick(item, itemFields);
export const orderView = (order: OrderEntity) => pick(order, [
  ...billFields, 'version', 'lastEditedByName', 'cancellationStatus', 'cancellationReason',
  'cancellationRequestedByName',
]);
export const ticketHistory = (kot: KotEntity) => ({
  ...pick(kot, ['id', 'kotNumber', 'kitchenStation', 'status']),
  items: kot.items.map(line => pick(line, ['itemName', 'quantity'])),
});

export function orderSnapshot(order: OrderEntity, table: TableEntity | null, items: OrderItemEntity[],
  kots: KotEntity[], activities: OrderActivityEntity[]) {
  return {
    order: orderView(order),
    table: table && tableView(table),
    items: items.map(itemView),
    kots: kots.map(ticketHistory),
    activities: activities.map(activityView),
  };
}

// Preserve the old activity badge count (up to 50). Only reception displays the full trail.
export function registerView(snapshot: ReturnType<typeof orderSnapshot>) {
  return {
    order: snapshot.order, table: snapshot.table, items: snapshot.items,
    activityCount: snapshot.activities.length,
    activities: snapshot.activities.slice(0, 12),
  };
}
