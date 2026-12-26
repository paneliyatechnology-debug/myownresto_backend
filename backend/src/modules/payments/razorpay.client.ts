import { QrCode, QrPayment, checkQr } from './upi-qr';
import { BadGatewayException, Logger, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import * as crypto from 'crypto';

export class QrProviderOutage extends ServiceUnavailableException {}
interface TestLink {
  id:string; amount:number; amount_paid:number; currency:string; status:string;
  short_url:string; expire_by:number; notes?:{posSandbox?:string};
}
interface RazorpayOrder { id: string; amount: number; currency: string; }
interface CheckoutOrder extends RazorpayOrder {
  receipt:string; status:string; amount_paid:number|null; amount_due:number; attempts:number;
}

class OrderFailure extends BadGatewayException {
  constructor(message:string, readonly retryable:boolean) { super(message); }
}
export class OrderPending extends ServiceUnavailableException {
  constructor() { super('Waiting for Razorpay to confirm the order. Try Pay once again in 30 seconds.'); }
}
interface RazorpayPayment { method?: string; id: string; order_id: string; amount: number; currency: string; status: string; }

/** Validate exactly the bytes received from Razorpay, before parsing JSON. */
export function verifyRazorpayWebhook(rawBody: Buffer, signature: string, secret: string): void {
  if (!secret || !Buffer.isBuffer(rawBody) || !/^[a-fA-F0-9]{64}$/.test(signature || '')) {
    throw new UnauthorizedException('Invalid webhook signature');
  }
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const actual = Buffer.from(signature, 'hex');
  if (actual.length !== expected.length || !crypto.timingSafeEqual(expected, actual)) {
    throw new UnauthorizedException('Invalid webhook signature');
  }
}

/** Razorpay requests and verification stay on the server; secrets never reach checkout. */
export class RazorpayClient {
  async refundBooking(payment:string, amount:number, booking:string, existing?:string|null, reconcile=false) {
    if (!/^pay_[A-Za-z0-9]+$/.test(payment) || !Number.isSafeInteger(amount) || amount<=0 ||
        !/^[a-f0-9-]{36}$/.test(booking) || (existing && !/^rfnd_[A-Za-z0-9]+$/.test(existing)))
      throw new Error('Invalid refund details');
    const base = '/payments/'+payment+'/refund';
    if (!existing && reconcile) {
      const refunds=await this.request<{items:{id:string;amount:number;payment_id:string}[]}>(base+'s');
      if (refunds.items.length) {
        const full=refunds.items.find(r=>r.amount===amount && r.payment_id===payment);
        if(!full || !/^rfnd_[A-Za-z0-9]+$/.test(full.id)) throw new BadGatewayException('Review existing refund');
        existing=full.id;
      }
    }
    const result = await this.request<{id:string;payment_id:string;amount:number;currency:string;status:string}>(
      existing ? '/refunds/'+existing : base,
      existing ? {} : {method:'POST',headers:{'X-Refund-Idempotency':booking},
        body:JSON.stringify({amount,speed:'normal',receipt:booking})});
    if (!/^rfnd_[A-Za-z0-9]+$/.test(result.id) || (existing && existing!==result.id) ||
        result.payment_id!==payment || result.amount!==amount || result.currency!=='INR' ||
        !['processed','pending','failed'].includes(result.status))
      throw new BadGatewayException('Refund does not match booking');
    return result;
  }
  constructor(private readonly keyId?: string, private readonly keySecret?: string) {}

  async createPosQr(orderId: string, amount: number) {
    const qr = await this.request<QrCode>('/payments/qr_codes', {
      method: 'POST',
      body: JSON.stringify({
        type: 'upi_qr', usage: 'single_use', fixed_amount: true, payment_amount: amount,
        close_by: Math.floor(Date.now()/1000) + 300, notes: { orderId },
      }),
    });
    return checkQr(qr, amount);
  }

  async sandboxLink(scope:string,amount:number,id?:string) {
    if (!this.keyId?.startsWith('rzp_test_') || (id !== undefined && !/^plink_[a-zA-Z0-9]+$/.test(id)))
      throw new UnauthorizedException('Invalid test checkout');
    const link = id
      ? await this.request<TestLink>('/payment_links/'+id)
      : await this.request<TestLink>('/payment_links',{method:'POST',body:JSON.stringify({
          amount,currency:'INR',description:'MyOwnResto sandbox only',notes:{posSandbox:scope},
          notify:{sms:false,email:false},reminder_enable:false,expire_by:Math.floor(Date.now()/1000)+1800,
        })});
    if (link.notes?.posSandbox!==scope || link.amount!==amount || link.currency!=='INR' ||
        !/^plink_[a-zA-Z0-9]+$/.test(link.id) || (id && link.id!==id) ||
        !Number.isSafeInteger(link.expire_by) || !/^https:\/\/(?:rzp\.io|rzp\.pay|(?:[a-z0-9-]+\.)*razorpay\.com)\//i.test(link.short_url))
      throw new BadGatewayException('Unexpected Razorpay test link');
    return link;
  }

  async qrPayments(id: string) {
    return this.request<{items: QrPayment[]}>(`/payments/qr_codes/${encodeURIComponent(id)}/payments`);
  }

  async qrStatus(id: string) {
    return this.request<QrCode>(`/payments/qr_codes/${encodeURIComponent(id)}`);
  }

  private credentials() {
    if (!this.keyId || !this.keySecret) throw new ServiceUnavailableException('Razorpay is not configured');
    return { keyId: this.keyId, keySecret: this.keySecret };
  }

  private async request<T>(path: string, options: RequestInit = {}, checkoutTimeout?:number): Promise<T> {
    const { keyId, keySecret } = this.credentials();
    let response: Response;
    try {
      response = await fetch(`https://api.razorpay.com/v1${path}`, {
        ...options,
        headers: { ...options.headers, Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(checkoutTimeout ?? 15000),
      });
    } catch {
      if (checkoutTimeout) throw new OrderFailure('Cannot reach Razorpay. Try Pay once again shortly.',true);
      throw new BadGatewayException('Unable to reach Razorpay');
    }
    if (!response.ok && checkoutTimeout) {
      const status=response.status;
      const error=(await response.json().catch(()=>null))?.error;
      // Never log provider descriptions, headers, receipts or customer details.
      const code=typeof error?.code==='string' && /^[A-Z_]{1,48}$/.test(error.code)?error.code:'UNKNOWN';
      Logger.warn(`Checkout ${options.method || 'GET'} orders: HTTP ${status} ${code}`,'Razorpay');
      if(status===401 || status===403)
        throw new OrderFailure('Razorpay declined platform access. Contact MyOwnResto support.',false);
      if(status===429) throw new OrderFailure('Razorpay is busy. Wait a minute before retrying.',false);
      if(status===408 || status>=500)
        throw new OrderFailure('Razorpay is temporarily unavailable. Try Pay once again shortly.',true);
      throw new OrderFailure('Razorpay declined this checkout. Contact support if the problem continues.',false);
    }
    if (!response.ok && path === '/payments/qr_codes') {
      if (response.status >= 500 || response.status === 429)
        throw new QrProviderOutage('Razorpay QR service returned HTTP ' + response.status + '. Try again later. If this continues, ask Razorpay support to check QR access for this account.');
      throw new BadGatewayException('Razorpay declined QR creation. Check QR Codes access for this account and mode.');
    }
    if (!response.ok) throw new BadGatewayException('Razorpay request failed');
    if (checkoutTimeout) return response.json().catch(()=>{
      throw new OrderFailure('Incomplete Razorpay response. Try Pay once again shortly.',true);
    });
    return response.json() as Promise<T>;
  }

  // Only for one-time plan orders. Never retry a debit, refund or mandate.
  async createPlanOrder(amount:number, attemptId:string, recover=false):Promise<RazorpayOrder> {
    const receipt='saas_'+attemptId.replace(/-/g,'');
    if(!/^saas_[a-f0-9]{32}$/.test(receipt) || !Number.isSafeInteger(amount) || amount<=0)
      throw new Error('Invalid checkout details');
    let order:CheckoutOrder|undefined;
    if(!recover) {
      try {
        order=await this.request<CheckoutOrder>('/orders',{
          method:'POST',body:JSON.stringify({amount,currency:'INR',receipt}),
        },6500);
      } catch(error) {
        if(!(error instanceof OrderFailure) || !error.retryable) throw error;
      }
    }
    // The order list can lag behind a successful POST. A missing result
    // is not proof that it is safe to repeat the POST.
    if(!order) {
      const result=await this.request<{items:CheckoutOrder[]}>('/orders?receipt='+receipt,{},3000)
        .catch(()=>{throw new OrderPending();});
      if(!Array.isArray(result?.items) || !result.items.length) throw new OrderPending();
      if(result.items.length>1)
        throw new BadGatewayException('Check plan payment history before retrying.');
      order=result.items[0];
    }
    // The receipt search returns null for amount_paid on an untouched order.
    if(order?.receipt!==receipt || order.status!=='created' || order.attempts!==0 ||
       order.amount_due!==amount || (order.amount_paid!==0 && order.amount_paid!==null) ||
       order.amount!==amount || order.currency!=='INR' || !/^order_[a-zA-Z0-9]+$/.test(order.id))
      throw new BadGatewayException('Check plan payment history before retrying.');
    return order;
  }

  subscriptionRequest<T>(path: string, body?: object) {
    return this.request<T>(path, body ? { method: "POST", body: JSON.stringify(body) } : {});
  }

  async createOrder(amountPaise: number, receipt: string): Promise<RazorpayOrder> {
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0 || !receipt || receipt.length > 40) {
      throw new Error('Invalid Razorpay order amount or receipt');
    }
    return this.request<RazorpayOrder>('/orders', {
      method: 'POST', body: JSON.stringify({ amount: amountPaise, currency: 'INR', receipt }),
    });
  }

  async testConnection(): Promise<void> {
    await this.request('/orders?count=1');
  }

  verifyCheckoutSignature(serverOrderId: string, paymentId: string, signature: string): void {
    const { keySecret } = this.credentials();
    if (!/^order_[A-Za-z0-9]+$/.test(serverOrderId) || !/^pay_[A-Za-z0-9]+$/.test(paymentId) || !/^[a-fA-F0-9]{64}$/.test(signature)) {
      throw new UnauthorizedException('Invalid payment signature');
    }
    const expected = crypto.createHmac('sha256', keySecret).update(`${serverOrderId}|${paymentId}`).digest();
    const actual = Buffer.from(signature, 'hex');
    if (actual.length !== expected.length || !crypto.timingSafeEqual(expected, actual)) throw new UnauthorizedException('Invalid payment signature');
  }

  async assertCapturedPayment(paymentId: string, serverOrderId: string, expectedAmountPaise: number): Promise<RazorpayPayment> {
    if (!/^pay_[A-Za-z0-9]+$/.test(paymentId)) throw new UnauthorizedException('Invalid payment');
    const payment = await this.request<RazorpayPayment>(`/payments/${encodeURIComponent(paymentId)}`);
    if (payment.id !== paymentId || payment.order_id !== serverOrderId || payment.amount !== expectedAmountPaise || payment.currency !== 'INR' || payment.status !== 'captured') {
      throw new UnauthorizedException('Payment has not been captured for this order');
    }
    return payment;
  }
}

