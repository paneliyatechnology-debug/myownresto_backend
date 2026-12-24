import { paidInvoice, paidTerms, Renewals } from './renewal';
import { GrowthService } from './growth.module';

describe('Razorpay renewal', () => {
  const now=Math.floor(Date.now()/1000);
  const invoice={subscription_id:'sub_123',payment_id:'pay_123',order_id:'order_123',amount_paid:49900,
    currency:'INR',status:'paid',billing_start:now,billing_end:now+1000};
  it('accepts a matching paid term',()=>expect(paidInvoice(invoice,'sub_123',49900)).toBe(true));
  it('accepts early yearly test charges only after a contiguous paid period',()=>{
    const first={...invoice,amount_paid:499000,billing_end:now+365*86400};
    const next={...first,payment_id:'pay_456',order_id:'order_456',
      billing_start:first.billing_end,billing_end:first.billing_end+366*86400};
    const terms=(previous:typeof first,test=true)=>paidTerms([next,previous],'sub_123',499000,test);
    expect(terms(first)).toEqual([first,next]);
    expect(terms(first,false)).toEqual([first]);
    expect(terms({...first,status:'issued'})).toEqual([]);
    expect(terms({...first,subscription_id:'sub_other'})).toEqual([]);
    expect(terms({...first,amount_paid:1})).toEqual([]);
    expect(terms({...first,billing_end:first.billing_end-1})).toHaveLength(1);
  });
  it.each([{subscription_id:'sub_456'},{amount_paid:100},{status:'issued'},{currency:'USD'},
    {payment_id:''},{billing_end:now},{billing_start:now+500}])('rejects %p',bad=>{
    expect(paidInvoice({...invoice,...bad},'sub_123',49900)).toBe(false);
  });
  it('does not allow cancellation across tenants',async()=>{
    const config=jest.fn();
    const service=new Renewals({query:async()=>[]} as any,config,{});
    await expect(service.action('other','cancel',{subscriptionId:'sub_123'})).rejects.toThrow();
    expect(config).not.toHaveBeenCalled();
  });
  it('blocks a second purchase until the mandate stops',async()=>{
    const service=new Renewals({query:async()=>[{id:1}]} as any,jest.fn(),{});
    await expect(service.assertUnlocked('tenant')).rejects.toThrow(/Stop auto-renewal/);
  });
  it('keeps POS available after expiry without extending premium entitlements',async()=>{
    const repo={findOne:async()=>({expiresAt:new Date(1),planCode:'enterprise',entitlements:['ai']})};
    const svc=new GrowthService({} as any,{} as any,{} as any,repo as any,{} as any,{} as any);
    expect(await svc.assertEntitlement('t','o','pos')).toBe(true);
    await expect(svc.assertEntitlement('t','o','ai')).rejects.toThrow();
  });
});
