export type PlanCode = string;

export const PLAN_ENTITLEMENTS: Record<PlanCode, string[]> = {
  free: ['pos', 'reports', 'adstudio'],
  pro: ['pos', 'reports', 'adstudio', 'inventory', 'cloud_backup'],
  enterprise: ['pos', 'reports', 'adstudio', 'inventory', 'cloud_backup', 'aggregators', 'loyalty', 'kiosk', 'ai'],
};


export function checkoutMode() {
  return process.env.SAAS_CHECKOUT_MODE==='live' ? 'live' : 'test';
}
export function blocked(sub:{status:string;expiresAt:Date|null;isTest:boolean}) {
  return !['trial','active','grace'].includes(sub.status) || !!(sub.expiresAt && sub.expiresAt.getTime()<=Date.now())
    || (sub.isTest && checkoutMode()!=='test');
}

// Shared reads used by the register remain available even without management permissions.
export function moduleAccess(path:string,method:string,features:string[]){
  const [area,child,action]=path.toLowerCase().replace(/^\/(?:api\/v1\/)?/,'').split('/');
  const has=(...keys:string[])=>keys.some(key=>features.includes(key));
  switch(area){
    case 'inventory': case 'recipes':case 'suppliers':case 'purchase-orders':case 'shifts':return has('inventory');
    case 'staff':return has('staff');
    case 'permissions':return has('roles');
    case 'customers':return has('loyalty');
    case 'online-orders':case 'online-menu':case 'qr-codes':return has('online_orders');
    case 'multi-outlet':return has('multi_outlet') || (method==='GET' && child==='bootstrap');
    case 'orders':return method==='GET'?has('pos','orders','home','reports','kds','tables','online_orders','accounting'):has('orders','pos');
    case 'payments':if(child==='razorpay')return has('settings');return method==='GET'?has('orders','pos','home','reports','accounting','expenses'):has('pos','orders');
    case 'tables':return method==='GET'?has('tables','pos','orders','home','online_orders','bookings'):has('tables');
    case 'kds':return child==='printers'||path.endsWith('/reprint')?has('settings','pos','orders','kds'):has('kds');
    case 'menu':return method==='GET'?has('menu','inventory','pos','orders','online_orders','home','reports'):has('menu');
    case 'accounting':return child==='sale-journal'?has('pos','orders','accounting'):has('accounting');
    case 'reports':return child==='gst'?has('accounting','reports'):has('reports');
    case 'tasks':return has('staff');
    case 'expenses':return has('expenses');
    case 'outlets':return method==='GET'||has('settings','multi_outlet');
    case 'audit-logs':case 'razorpay':return has('settings');
    case 'reservations':case 'waitlist':return has('bookings');
    case 'growth':return child==='aggregator'?has('aggregators'):child==='dashboard'?has('aggregators','bookings','adstudio'):has('bookings');
    case 'swiggy':case 'aggregators':return has('aggregators');
    case 'ai':case 'adstudio':case 'kiosk':return has(area);
    default:return true;
  }
}

// Anonymous channels cannot rely on the staff JWT guard.
export async function publicChannelEnabled(db: Pick<import('typeorm').EntityManager,'query'>,
  tenant:string,outlet:string,feature:'aggregators'|'bookings'|'adstudio'|'online_orders'){
  const [row]=await db.query(`SELECT s.status,s.is_test AS "isTest",s.expires_at AS "expiresAt",
    s.requires_payment,coalesce(s.entitlements,p.free_features) AS features
    FROM outlets o JOIN tenants t ON t.id=o.tenant_id CROSS JOIN saas_policy p
    LEFT JOIN subscriptions s ON s.tenant_id=t.id
    WHERE t.id=$1 AND o.id=$2 AND t.is_active AND o.is_active AND ($3::text<>'bookings' OR o.outlet_type IN ('dine_in','cafe','other'))`,[tenant,outlet,feature]);
  return !!row && (!row.requires_payment||!blocked(row)) && row.features.includes(feature);
}

// Some read endpoints are shared by several pages. Keep their role checks in
// sync with the consumers, in addition to each controller's action permissions.
export function roleAccess(path:string,method:string,permissions:string[]){
  const [area,child,action]=path.toLowerCase().replace(/^\/(?:api\/v1\/)?/,'').split('/');
  const any=(...keys:string[])=>keys.some(key=>permissions.includes(key));
  switch(area){
    case 'online-orders':return any('create_order','settle_bill');
    case 'online-menu':case 'qr-codes':return any('edit_menu');
    case 'inventory':case 'recipes':case 'purchase-orders':case 'suppliers':return any('manage_stock');
    case 'shifts':return any('manage_stock') || (method==='GET' && any('view_reports'));
    case 'customers':return any('create_order','settle_bill','view_reports');
    case 'tasks':return any('manage_staff');
    case 'kds':
      if(child==='printers')return method==='GET'||action==='bill'||(action==='usb'&&!path.endsWith('/test'))?any('create_order','settle_bill','manage_devices','update_kds','view_reports'):any('manage_devices');
      return path.endsWith('/reprint')?any('update_kds','create_order','settle_bill'):any('update_kds');
    case 'growth':if(child==='dashboard')return any('view_reports');break;
    case 'orders':case 'payments':
      if(method==='GET')return any('create_order','settle_bill','update_kds','view_reports','manage_outlets','edit_menu');
  }
  return true;
}
