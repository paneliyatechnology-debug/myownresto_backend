import {applyBillDetails} from './bill-details';
import {OrderEntity} from './entities/order.entity';
import {AuthenticatedUser} from '../auth/decorators/auth.decorators';
import {EntityManager} from 'typeorm';

describe('Review shared bill before settlement', () => {
  const manager = {
    find: async () => [{unitPricePaise:10000,quantity:2,gstRate:5,gstMode:'exclusive',isVoided:false}],
    save: jest.fn(),
  } as unknown as EntityManager;
  const actor = {permissions:['give_discount']} as unknown as AuthenticatedUser;
  const details = {customerName:'  Guest  ',customerPhone:'9876543210',adjustments:{discountPaise:2000,serviceChargeRate:10}};
  it('discounts before GST and service and saves trimmed contact',async()=>{
    const order = {subtotalPaise:20000,deliveryChargePaise:0} as OrderEntity;
    await applyBillDetails(manager,order,actor,details);
    expect(order).toMatchObject({customerName:'Guest',customerPhone:'9876543210',gstPaise:900,serviceChargePaise:1800,totalPaise:20700});
  });
  it('rejects malformed numbers, unauthorized adjustments and partially paid bills',async()=>{
    const order = {subtotalPaise:20000,paidPaise:100} as OrderEntity;
    await expect(applyBillDetails(manager,order,actor,{customerPhone:'12'})).rejects.toThrow('phone');
    await expect(applyBillDetails(manager,order,{...actor,permissions:[]},details)).rejects.toThrow('permission');
    await expect(applyBillDetails(manager,order,actor,details)).rejects.toThrow('partially');
  });
});
