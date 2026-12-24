import {blocked} from './catalog';
describe('Paid signup access',()=>{
  it.each(['trial','active','grace'])('closes %s at expiry without a grace bypass',status=>{
    const sub={status,isTest:false,expiresAt:new Date(Date.now()+86400000)};
    expect(blocked(sub)).toBe(false);
    expect(blocked({...sub,expiresAt:new Date()})).toBe(true);
  });
  it.each(['pending','cancelled','unknown'])('blocks %s even with future expiry',status=>{
    expect(blocked({status,isTest:false,expiresAt:new Date(Date.now()+86400000)})).toBe(true);
  });
});

import {moduleAccess} from './catalog';
describe('Feature boundary',()=>{
  it.each([['inventory/ingredients','inventory'],['customers','loyalty'],['menu/items','menu'],['reports/summary','reports'],['kds/kots','kds'],['swiggy/connection','aggregators'],['ai/assistant','ai'],['permissions/matrix','roles'],['online-menu','online_orders']])('checks %s', (path,key)=>{
    expect(moduleAccess('/api/v1/'+path,'POST',[])).toBe(false);
    expect(moduleAccess('/api/v1/'+path,'POST',[key])).toBe(true);
  });
  it('allows register menu reads without granting menu management',()=>{
    expect(moduleAccess('/api/v1/menu/items','GET',['pos'])).toBe(true);
    expect(moduleAccess('/api/v1/menu/items','PATCH',['pos'])).toBe(false);
  });
});

import {roleAccess} from './catalog';
import {effectivePermissions} from '../auth/constants/permissions.constant';
describe('Feature boundaries',()=>{
  it.each([
    ['bookings','waitlist'],['bookings','growth/reservations'],['bookings','growth/waitlist'],
    ['bookings','reservations'],['settings','payments/razorpay/settings'],['settings','audit-logs'],
    ['aggregators','growth/aggregator/orders'],['adstudio','adstudio/coupons'],['orders','payments/settlement'],
    ['kiosk','kiosk/config'],['accounting','accounting/journals'],['multi_outlet','multi-outlet/hierarchy'],
    ['expenses','expenses'],['staff','staff'],['tables','tables'],['pos','orders'],
  ])('%s protects %s',(key,url)=>{
    expect(moduleAccess('/api/v1/'+url,'POST',[])).toBe(false);
    expect(moduleAccess('/api/v1/'+url,'POST',[key])).toBe(true);
  });
  it('protects both Swiggy paths',()=>{
    for(const path of ['/swiggy/connection','/api/v1/swiggy/connection'])
      expect(moduleAccess(path,'GET',['pos'])).toBe(false);
  });
  it('honours explicit booking revocation on legacy roles',()=>{
    const create={key:'create_order',allowed:true};
    expect(effectivePermissions([create])).toContain('manage_bookings');
    expect(effectivePermissions([create,{key:'manage_bookings',allowed:false}])).not.toContain('manage_bookings');
  });
  it.each([['kds/kots','update_kds'],['online-orders','create_order'],['inventory/ingredients','manage_stock'],['qr-codes','edit_menu']])('checks role on %s',(path,key)=>{
    expect(roleAccess('/api/v1/'+path,'GET',[])).toBe(false);
    expect(roleAccess('/api/v1/'+path,'GET',[key])).toBe(true);
  });
});
