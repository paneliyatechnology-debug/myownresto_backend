import { checkQr, capturedUpi } from './upi-qr';
import { RazorpayClient } from './razorpay.client';

const code = {id:'qr_123',type:'upi_qr',usage:'single_use',fixed_amount:true,payment_amount:60900,
  status:'active',close_by:Math.floor(Date.now()/1000)+300,image_url:'https://rzp.io/i/abc',payments_count_received:0};
const paid = {id:'pay_123',currency:'INR',method:'upi',amount:60900,amount_refunded:0,status:'captured',captured:true};

afterEach(()=>jest.restoreAllMocks());
it('requests a fixed value single-use QR and reads payments only from that QR',async()=>{
  const request=jest.spyOn(global,'fetch')
    .mockResolvedValueOnce(Response.json(code))
    .mockResolvedValueOnce(Response.json({items:[paid]}));
  const client=new RazorpayClient('rzp_live_fixture','fixture');
  const qr=await client.createPosQr('order',60900);
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({
    type:'upi_qr',usage:'single_use',fixed_amount:true,payment_amount:60900,notes:{orderId:'order'}});
  expect(capturedUpi((await client.qrPayments(qr.id)).items,60900)).toBe('pay_123');
  expect(request.mock.calls[1][0]).toBe('https://api.razorpay.com/v1/payments/qr_codes/qr_123/payments');
});
it('rejects invalid provider codes',()=>{
  for(const change of [{status:'closed'},{usage:'multiple_use'},{fixed_amount:false},{payment_amount:609},{image_url:'https://rzp.io.example.org/i/x'},{close_by:1}])
    expect(()=>checkQr({...code,...change},60900)).toThrow();
});
it('never confirms unverified, refunded, duplicate or mismatched payments',()=>{
  expect(capturedUpi([paid,paid],60900)).toBeUndefined();
  for(const change of [{status:'authorized'},{captured:false},{amount:609},{currency:'USD'},{amount_refunded:1},{method:'card'}])
    expect(capturedUpi([{...paid,...change}],60900)).toBeUndefined();
});

import { RazorpayAccountService } from './razorpay-account.service';

describe('owner sandbox QR', () => {
  const actor = {roleName:'owner',tenantId:'tenant',outletId:'outlet'} as any;
  const service = new RazorpayAccountService({} as any,{} as any);
  it('permits a verified disabled test account only for preview',async()=>{
    jest.spyOn(service,'secrets').mockResolvedValue({account:{keyId:'rzp_test_fixture',enabled:false,lastVerifiedAt:new Date()},keySecret:'fixture'} as any);
    jest.spyOn(global,'fetch').mockResolvedValue(Response.json(code));
    await expect(service.previewQr(actor,60900)).resolves.toEqual({imageUrl:code.image_url,expiresAt:code.close_by*1000});
    await expect(service.resolveEnabledClient('tenant','outlet',true)).rejects.toThrow('Test key');
  });
  it('rejects cashiers and live keys before contacting Razorpay',async()=>{
    jest.spyOn(service,'secrets').mockResolvedValue({account:{keyId:'rzp_live_fixture',lastVerifiedAt:new Date()}} as any);
    await expect(service.previewQr({...actor,roleName:'cashier'},60900)).rejects.toThrow('owner');
    await expect(service.previewQr(actor,60900)).rejects.toThrow('Test key');
  });
  it('distinguishes a provider outage from incorrect credentials',async()=>{
    jest.spyOn(global,'fetch').mockResolvedValue(Response.json({}, {status:500}));
    await expect(new RazorpayClient('rzp_test_fixture','fixture').createPosQr('sandbox',60900)).rejects.toThrow('HTTP 500');
  });
});

it('uses a scoped sandbox checkout link after a QR outage and verifies the full test amount',async()=>{
  const service=new RazorpayAccountService({} as any,{} as any);
  const actor={roleName:'owner',tenantId:'a',outletId:'b'} as any;
  jest.spyOn(service,'secrets').mockResolvedValue({account:{keyId:'rzp_test_fixture',lastVerifiedAt:new Date()},keySecret:'fixture'} as any);
  let notes: unknown;
  const link={short_url:'https://rzp.io/i/test',id:'plink_test',amount:15000,currency:'INR',expire_by:2000000000};
  jest.spyOn(global,'fetch').mockResolvedValueOnce(Response.json({},{status:500}))
    .mockImplementationOnce(async(_,init)=>{notes=JSON.parse(String(init?.body)).notes;return Response.json({...link,notes});})
    .mockImplementation(async()=>Response.json({...link,notes,status:'paid',amount_paid:15000}));
  await expect(service.previewQr(actor,15000)).resolves.toMatchObject({checkoutUrl:link.short_url});
  await expect(service.previewQr(actor,15000,link.id)).resolves.toMatchObject({paid:true});
  await expect(service.previewQr({...actor,outletId:'c'},15000,link.id)).rejects.toThrow();
  await expect(service.previewQr(actor,20000,link.id)).rejects.toThrow();
});
