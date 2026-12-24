import {BadRequestException, ForbiddenException} from '@nestjs/common';
import type {AuthenticatedUser} from '../auth/decorators/auth.decorators';
import {billingHistory} from './billing-history';

const owner = {tenantId:'hotel-a',roleName:'owner'} as AuthenticatedUser;

it.each(['manager','kitchen','cashier'])('rejects %s before querying billing', async roleName => {
  const query = jest.fn();
  await expect(billingHistory({query},{...owner,roleName},'payments','0')).rejects.toThrow(ForbiddenException);
  expect(query).not.toHaveBeenCalled();
});
it.each([['users','0'],['plans','-1'],['payments','1.5']])('rejects invalid history request %s %s',async (view,page)=>{
  await expect(billingHistory({query:jest.fn()},owner,view,page)).rejects.toThrow(BadRequestException);
});
it.each(['payments','plans'])('paginates %s within the signed-in tenant', async view => {
  const rows = Array.from({length:11},(_,id)=>({id}));
  const query = jest.fn().mockResolvedValue(rows);
  expect(await billingHistory({query},owner,view,'2')).toEqual({items:rows.slice(0,10),more:true});
  expect(query).toHaveBeenCalledWith(expect.stringContaining('LIMIT 11 OFFSET $2'),['hotel-a',20]);
});

import {invoiceDetails} from './billing-history';
it('limits invoice details to the owner and their own captured payment',async()=>{
  const id='bbbbbbbb-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const query=jest.fn().mockResolvedValue([]);
  await expect(invoiceDetails({query},{...owner,roleName:'manager'},id)).rejects.toThrow(ForbiddenException);
  await expect(invoiceDetails({query},owner,'bad')).rejects.toThrow(BadRequestException);
  expect(query).not.toHaveBeenCalled();
  await expect(invoiceDetails({query},owner,id)).rejects.toThrow('Invoice unavailable');
  expect(query).toHaveBeenCalledWith(expect.stringContaining("r.status='captured'"),[owner.tenantId,id]);
});
