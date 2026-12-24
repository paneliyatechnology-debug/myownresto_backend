import type { MenuItemEntity } from './entities/menu-item.entity';

export const registerItemFields = [
  'id', 'categoryId', 'name', 'description', 'dietaryType', 'basePricePaise', 'gstRate', 'gstMode',
  'hsnCode', 'barcode', 'imageUrl', 'kitchenStation', 'isAvailable', 'dineInAvailable', 'takeawayAvailable', 'sortOrder',
] satisfies (keyof MenuItemEntity)[];

// Parent IDs are only needed for the join. Keep the original option order for default selection.
export function groupMenuOptions<T extends { itemId: string }>(rows: T[]) {
  const groups = new Map<string, Omit<T, 'itemId'>[]>();
  for (const { itemId, ...option } of rows) {
    const group = groups.get(itemId);
    if (group) group.push(option);
    else groups.set(itemId, [option]);
  }
  return groups;
}
