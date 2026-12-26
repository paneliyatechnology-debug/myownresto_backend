import { OrdersController } from './orders.controller';
import { AuthenticatedUser } from '../auth/decorators/auth.decorators';
import { ForbiddenException } from '@nestjs/common';
import { PaymentsController } from '../payments/payments.controller';
import { ReportsController } from '../reports/reports.module';

const staff = (permissions:string[]):AuthenticatedUser => ({
  tenantId:'restaurant', outletId:'main', userId:'staff', roleName:'staff',roleId:'role',
  features:['home','reports','orders','pos'], permissions,
});
const service = { listOrders:jest.fn(), getDashboardSummary:jest.fn(),listOrderPayments:jest.fn() };
const orders = new OrdersController(service as any);
const payments = new PaymentsController(service as any, {} as any);
const reports = new ReportsController(service as any);

it.each(['create_order','settle_bill','update_kds','edit_menu'])('blocks financial summaries for %s', permission=>{
  const user=staff([permission]);
  for(const view of ['report','dashboard']){
    expect(()=>orders.listOrders(user,undefined,undefined,undefined,view)).toThrow(ForbiddenException);
  }
  if(permission!=='settle_bill'){
    expect(()=>orders.listOrders(user)).toThrow(ForbiddenException);
    expect(()=>payments.listOrderPayments(user,'bill')).toThrow(ForbiddenException);
  }
});
it('keeps single bill lookup and cashier history available',()=>{
  orders.listOrders(staff(['create_order']),undefined,undefined,undefined,undefined,'bill');
  orders.listOrders(staff(['settle_bill']),undefined,undefined,undefined,'history');
  expect(service.listOrders).toHaveBeenCalledTimes(2);
});
it('limits summaries to the selected outlet and entitled dashboards',()=>{
  const user=staff(['view_reports']);
  reports.summary(user);
  expect(service.getDashboardSummary).toHaveBeenCalledWith('restaurant','main');
  expect(()=>reports.summary(user,'other')).toThrow(ForbiddenException);
  expect(()=>orders.listOrders({...user, features:['pos']},undefined,undefined,undefined,'dashboard')).toThrow(ForbiddenException);
});
