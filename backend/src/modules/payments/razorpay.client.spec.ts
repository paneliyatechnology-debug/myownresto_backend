import * as crypto from 'crypto';
import { RazorpayClient, verifyRazorpayWebhook } from './razorpay.client';

describe('RazorpayClient', () => {
  afterEach(() => jest.restoreAllMocks());
  it('checks signatures using the server order ID and rejects tampering', () => {
    const client = new RazorpayClient('rzp_test_id', 'secret');
    const signature = crypto.createHmac('sha256', 'secret').update('order_123|pay_456').digest('hex');
    expect(() => client.verifyCheckoutSignature('order_123', 'pay_456', signature)).not.toThrow();
    expect(() => client.verifyCheckoutSignature('order_999', 'pay_456', signature)).toThrow();
  });
  it('accepts only captured payments matching order, amount and currency', async () => {
    const client = new RazorpayClient('rzp_test_id', 'secret');
    jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({ id: 'pay_456', order_id: 'order_123', amount: 10000, currency: 'INR', status: 'captured' }), { status: 200 }));
    await expect(client.assertCapturedPayment('pay_456', 'order_123', 10000)).resolves.toMatchObject({ status: 'captured' });
    await expect(client.assertCapturedPayment('pay_456', 'order_123', 20000)).rejects.toThrow();
  });
  it('fails closed if credentials are missing', async () => {
    const client = new RazorpayClient('', '');
    await expect(client.createOrder(10000, 'receipt-1')).rejects.toThrow('Razorpay is not configured');
  });
  it('verifies webhook signatures against raw bytes and rejects tampering', () => {
    const body = Buffer.from('{ "event": "payment.captured" }');
    const signature = crypto.createHmac('sha256', 'webhook-secret').update(body).digest('hex');
    expect(() => verifyRazorpayWebhook(body, signature, 'webhook-secret')).not.toThrow();
    expect(() => verifyRazorpayWebhook(Buffer.from('{"event":"payment.captured"}'), signature, 'webhook-secret')).toThrow();
    expect(() => verifyRazorpayWebhook(body, signature, '')).toThrow();
  });
});

describe('advance cancellation refunds',()=>{
  const booking='9736dc07-5768-4470-bd52-02a232908ac2';
  const client=new RazorpayClient('rzp_test_qa','test');
  const match={id:'rfnd_123',payment_id:'pay_456',amount:10500,currency:'INR',status:'processed'};
  afterEach(()=>jest.restoreAllMocks());
  it('retries with identical details and a stable refund key',async()=>{
    const send=jest.spyOn(global,'fetch').mockImplementation(async()=>Response.json(match));
    for(let i=0;i<2;i++) await client.refundBooking('pay_456',10500,booking);
    for(const [url,opts] of send.mock.calls){
      expect(url).toBe('https://api.razorpay.com/v1/payments/pay_456/refund');
      expect(opts?.headers).toMatchObject({'X-Refund-Idempotency':booking});
      expect(opts?.body).toBe(JSON.stringify({amount:10500,speed:'normal',receipt:booking}));
    }
  });
  it('only fetches a pending refund by ID',async()=>{
    const send=jest.spyOn(global,'fetch').mockResolvedValue(Response.json({...match,status:'pending'}));
    expect((await client.refundBooking('pay_456',10500,booking,match.id)).status).toBe('pending');
    expect(send.mock.calls[0][0]).toBe('https://api.razorpay.com/v1/refunds/rfnd_123');
    expect(send.mock.calls[0][1]?.body).toBeUndefined();
  });
  it.each([{payment_id:'pay_other'},{amount:1},{currency:'USD'},{status:'unknown'}])('rejects mismatched confirmation %o',async change=>{
    jest.spyOn(global,'fetch').mockResolvedValue(Response.json({...match,...change}));
    await expect(client.refundBooking('pay_456',10500,booking)).rejects.toThrow();
  });
});

describe('one-time plan checkout',()=>{
  const client=new RazorpayClient('rzp_test_qa','test');
  const id='9736dc07-5768-4470-bd52-02a232908ac2';
  const order={id:'order_qa',currency:'INR',amount:99900,amount_due:99900,attempts:0,amount_paid:null,status:'created',receipt:'saas_'+id.replaceAll('-','')};
  afterEach(()=>jest.restoreAllMocks());
  it('does not send a second POST if the order index is delayed',async()=>{
    const send=jest.spyOn(global,'fetch').mockRejectedValueOnce(new Error('lost response'))
      .mockResolvedValueOnce(Response.json({items:[]})).mockResolvedValueOnce(Response.json({items:[order]}));
    await expect(client.createPlanOrder(order.amount,id)).rejects.toThrow(/30 seconds/);
    await expect(client.createPlanOrder(order.amount,id,true)).resolves.toEqual(order);
    expect(send.mock.calls.map(([,o])=>o?.method??'GET')).toEqual(['POST','GET','GET']);
    expect(send.mock.calls[2][0]).toBe('https://api.razorpay.com/v1/orders?receipt='+order.receipt);
  });
  it('recovers a gateway error by matching the exact receipt',async()=>{
    jest.spyOn(global,'fetch').mockResolvedValueOnce(new Response('',{status:502})).mockResolvedValueOnce(Response.json({items:[order]}));
    await expect(client.createPlanOrder(order.amount,id)).resolves.toEqual(order);
  });
  it.each([400,401,403,429])('does not retry HTTP %i or expose sensitive provider messages',async status=>{
    const send=jest.spyOn(global,'fetch').mockResolvedValue(Response.json({error:{description:'sensitive'}},{status}));
    await expect(client.createPlanOrder(order.amount,id)).rejects.not.toThrow('sensitive');
    expect(send).toHaveBeenCalledTimes(1);
  });
  it.each([{receipt:'other'},{attempts:1},{amount_due:0},{status:'paid'},{amount_paid:1},{amount:1},{currency:'USD'}])('rejects an unsafe recovery %p',async change=>{
    jest.spyOn(global,'fetch').mockResolvedValue(Response.json({items:[{...order,...change}]}));
    await expect(client.createPlanOrder(order.amount,id,true)).rejects.toThrow(/history/);
  });
});
