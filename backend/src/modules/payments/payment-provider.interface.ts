import * as crypto from 'crypto';

export interface CreateQrInput {
  orderId: string;
  orderNumber: string;
  amountPaise: number;
  merchantVpa?: string;
  merchantName?: string;
}

export interface CreateQrResult {
  provider: string;
  providerRef: string;
  upiQrPayload: string;
}

export interface PaymentProvider {
  readonly name: string;
  createUpiQr(input: CreateQrInput): Promise<CreateQrResult>;
  verifyWebhookSignature(rawBody: string, signature: string, secret: string): boolean;
  chargeEdcStub(amountPaise: number, terminalId: string): Promise<{ providerRef: string; approved: boolean }>;
  refund(providerRef: string, amountPaise: number): Promise<{ refundRef: string; status: 'refunded' }>;
}

export class RazorpaySandboxAdapter implements PaymentProvider {
  readonly name = 'razorpay_sandbox';

  async createUpiQr(input: CreateQrInput): Promise<CreateQrResult> {
    const providerRef = `qr_rzp_${input.orderId.slice(0, 8)}_${Date.now()}`;
    const rupees = (input.amountPaise / 100).toFixed(2);
    const vpa = input.merchantVpa || 'myownresto@razorpay';
    const pn = encodeURIComponent(input.merchantName || 'MyOwnResto Restaurant');
    const upiQrPayload = `upi://pay?pa=${vpa}&pn=${pn}&am=${rupees}&cu=INR&tr=${providerRef}&tn=${encodeURIComponent(input.orderNumber)}`;

    return {
      provider: this.name,
      providerRef,
      upiQrPayload,
    };
  }

  verifyWebhookSignature(rawBody: string, signature: string, secret: string): boolean {
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    if (expected.length !== signature.length) return false;
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
  }

  async chargeEdcStub(amountPaise: number, terminalId: string) {
    return {
      providerRef: `edc_${terminalId}_${amountPaise}_${Date.now()}`,
      approved: true,
    };
  }

  async refund(providerRef: string, amountPaise: number) {
    return {
      refundRef: `rfnd_${providerRef}_${amountPaise}`,
      status: 'refunded' as const,
    };
  }
}
