import {menuPrefix} from './feature-access';
export enum RoleName {
  QR_DISPLAY = 'qr_display',
  OWNER = 'owner',
  MANAGER = 'manager',
  CASHIER = 'cashier',
  WAITER = 'waiter',
  KITCHEN = 'kitchen',
}

export enum PermissionKey {
  VIEW_REPORTS = 'view_reports',
  GIVE_DISCOUNT = 'give_discount',
  VOID_BILL = 'void_bill',
  EDIT_MENU = 'edit_menu',
  REFUND = 'refund',
  MANAGE_STOCK = 'manage_stock',
  MANAGE_OUTLETS = 'manage_outlets',
  MANAGE_STAFF = 'manage_staff',
  MANAGE_DEVICES = 'manage_devices',
  VIEW_AUDIT_LOGS = 'view_audit_logs',
  MANAGE_BOOKINGS = 'manage_bookings',
  CREATE_ORDER = 'create_order',
  SETTLE_BILL = 'settle_bill',
  UPDATE_KDS = 'update_kds',
}

/**
 * Default permission matrix per role for every newly signed-up restaurant.
 */
export const DEFAULT_ROLE_PERMISSIONS: Record<RoleName, PermissionKey[]> = {
  [RoleName.QR_DISPLAY]: [],
  [RoleName.OWNER]: Object.values(PermissionKey),
  [RoleName.MANAGER]: [
    PermissionKey.VIEW_REPORTS,
    PermissionKey.GIVE_DISCOUNT,
    PermissionKey.VOID_BILL,
    PermissionKey.EDIT_MENU,
    PermissionKey.REFUND,
    PermissionKey.MANAGE_STOCK,
    PermissionKey.MANAGE_STAFF,
    PermissionKey.MANAGE_DEVICES,
    PermissionKey.VIEW_AUDIT_LOGS,
    PermissionKey.MANAGE_BOOKINGS,
    PermissionKey.CREATE_ORDER,
    PermissionKey.SETTLE_BILL,
    PermissionKey.UPDATE_KDS,
  ],
  [RoleName.CASHIER]: [
    PermissionKey.GIVE_DISCOUNT,
    PermissionKey.MANAGE_BOOKINGS,
    PermissionKey.CREATE_ORDER,
    PermissionKey.SETTLE_BILL,
  ],
  [RoleName.WAITER]: [PermissionKey.CREATE_ORDER, PermissionKey.MANAGE_BOOKINGS],
  [RoleName.KITCHEN]: [PermissionKey.UPDATE_KDS],
};

// Existing roles inherit their walk-in access until an administrator overrides it.
export function effectivePermissions(rows: {key:string;allowed:boolean}[]) {
  const keys=rows.filter(row=>row.allowed && !row.key.startsWith(menuPrefix)).map(row=>row.key);
  if(!rows.some(row=>row.key===PermissionKey.MANAGE_BOOKINGS) && keys.includes(PermissionKey.CREATE_ORDER))
    keys.push(PermissionKey.MANAGE_BOOKINGS);
  return keys;
}
