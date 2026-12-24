import {BadRequestException, ForbiddenException} from '@nestjs/common';
import type {AuthenticatedUser} from '../auth/decorators/auth.decorators';
import {billingProfile,invoiceSeries,splitTax,validGstin,recordPayment} from './subscription-tax';

const owner={roleName:'owner',tenantId:'tenant'} as AuthenticatedUser;
const buyer={name:'Hotel',address:'Rajkot',gstin:'24ABCDE1235F1Z5',state:'24'};

it('separates live and test numbers at midnight IST on April 1',()=>{
  expect(invoiceSeries(new Date('2026-03-31T18:29:59Z'),false)).toBe('S2526');
  expect(invoiceSeries(new Date('2026-03-31T18:30:00Z'),false)).toBe('S2627');
  expect(invoiceSeries(new Date('2026-03-31T18:30:00Z'),true)).toBe('T2627');
});
it('validates GSTIN state and checksum',()=>{
  expect(validGstin(buyer.gstin)).toBe(true);
  expect(validGstin('24ABCDE1235F1Z6')).toBe(false);
  expect(validGstin('99ABCDE1235F1Z6')).toBe(false);
});
it('rejects mismatched states and staff edits before writing',async()=>{
  const query=jest.fn();
  await expect(billingProfile({query},owner,{...buyer,state:'27'})).rejects.toThrow(BadRequestException);
  await expect(billingProfile({query},{...owner,roleName:'cashier'},buyer)).rejects.toThrow(ForbiddenException);
  expect(query).not.toHaveBeenCalled();
});
it.each([['24','24','CGST,SGST'],['24','27','IGST'],['04','04','CGST,UTGST'],['07','07','CGST,SGST']])('splits %s to %s without losing paise',(a,b,labels)=>{
  for(const total of [100,101,25000,49900,499000,999000]){
    const {net,parts}=splitTax(total,1800,a,b);
    expect(parts.map(p=>p.label).join(',')).toEqual(labels);
    expect(parts.reduce((v,p)=>v+p.value,net)).toBe(total);
    expect(parts.reduce((v,p)=>v+p.rate,0)).toBe(1800);
  }
});
it.each([true,false])('snapshots renewal data and only numbers complete profiles (%s)',async(ready)=>{
  const query=jest.fn().mockResolvedValueOnce([{business:'Hotel',buyerAddress:'Rajkot',buyerGstin:buyer.gstin,
    profile:ready?{name:'Platform',address:'Mumbai',gstin:'27ABCDE1235F1ZZ',rate:1800,sac:'998314'}:null,
    issued:new Date('2026-12-01')}]).mockResolvedValue([{last_number:9}]);
  await recordPayment({query},{tenant:'tenant',outlet:'outlet',plan:'pro',cycle:'yearly',test:true,
    amount:25000,subscription:'s',payment:'pay_1',mandate:'sub_1',attemptId:'attempt'});
  const payload=JSON.parse(query.mock.calls[query.mock.calls.length-1][1][5]);
  expect(payload.mandate).toBe('sub_1');
  if(ready)expect(payload.tax).toMatchObject({number:'T2627/00000009',net:21186,parts:[{label:'IGST',rate:1800,value:3814}]});
  else expect(payload.tax).toBeUndefined();
});
