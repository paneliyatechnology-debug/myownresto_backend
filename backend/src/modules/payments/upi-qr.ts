import { BadGatewayException } from '@nestjs/common';

export type QrCode = {
  id: string; usage: string; type: string; image_url: string; fixed_amount: boolean;
  payment_amount: number; close_by: number; status: string; payments_count_received: number;
};
export type QrPayment = {
  id: string; method: string; currency: string; status: string; amount: number;
  captured: boolean; amount_refunded: number;
};

export function checkQr(qr: QrCode, amount: number) {
  if (!/^qr_[A-Za-z0-9]+$/.test(qr.id) || qr.type !== 'upi_qr' || qr.usage !== 'single_use' ||
      qr.fixed_amount !== true || qr.payment_amount !== amount || qr.status !== 'active' ||
      !Number.isSafeInteger(qr.close_by) || qr.close_by <= Date.now()/1000 ||
      !/^https:\/\/(?:rzp\.io|(?:[a-z0-9-]+\.)*razorpay\.com)\//i.test(qr.image_url)) {
    throw new BadGatewayException('Razorpay returned an invalid QR. Do not collect payment.');
  }
  return qr;
}

export function capturedUpi(items: QrPayment[], amount: number) {
  const confirmed = items.filter(item => item.status === 'captured' && item.captured === true);
  if (confirmed.length !== 1) return;
  const payment = confirmed[0];
  if (payment.method === 'upi' && payment.currency === 'INR' && payment.amount === amount &&
      payment.amount_refunded === 0 && /^pay_[A-Za-z0-9]+$/.test(payment.id)) return payment.id;
}
