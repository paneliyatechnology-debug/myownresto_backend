import {availableFeatures, menuKeys, restrictedMenus} from './feature-access';
import {effectivePermissions} from './permissions.constant';

describe('Staff menu restrictions',()=>{
  it.each(menuKeys)('removes only %s from the active plan',key=>{
    const rows=[{key:'menu:'+key,allowed:false}];
    const all=[...menuKeys];
    expect(availableFeatures(all,restrictedMenus('manager',rows))).toEqual(all.filter(k=>k!==key));
    expect(availableFeatures(all,restrictedMenus('owner',rows))).toEqual(all);
    expect(availableFeatures([key],restrictedMenus('cashier',rows))).toEqual([]);
  });
  it('cannot grant a task or expand a plan via menu preferences',()=>{
    const rows=[{key:'menu:bookings',allowed:true},{key:'manage_bookings',allowed:false}];
    expect(effectivePermissions(rows)).toEqual([]);
    expect(availableFeatures(['home'],restrictedMenus('waiter',rows))).toEqual(['home']);
  });
});

import {withLocalAssistant} from './feature-access';
it('includes the local assistant with reports, respecting both role restrictions',()=>{
  expect(withLocalAssistant(['reports'])).toEqual(['reports','ai']);
  expect(withLocalAssistant(['reports'],['ai'])).toEqual(['reports']);
  expect(withLocalAssistant(['reports'],['reports'])).toEqual([]);
  expect(withLocalAssistant(['pos'])).toEqual(['pos']);
});
