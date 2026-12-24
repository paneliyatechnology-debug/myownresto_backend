import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { RazorpayAccountService } from '../payments/razorpay-account.service';
import { TestPaymentConfirmationService } from './test-payment-confirmation.service';
import { VerifiedPaymentConfirmationService } from './verified-payment-confirmation.service';

/** Test-mode groundwork. Live checkout stays unavailable until verification and recovery are complete. */
@Injectable()
export class RazorpayTestOrderService {
  constructor(private readonly db: DataSource, private readonly accounts: RazorpayAccountService, private readonly confirmation: TestPaymentConfirmationService, @Optional() private readonly verifiedConfirmation?: VerifiedPaymentConfirmationService) {}

  async create(orderId: string, token: string) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId) || typeof token !== 'string' || !token.trim()) {
      throw new NotFoundException('Order not found');
    }
    const matches = await this.db.query(
      'SELECT id, tenant_id, outlet_id, total_paise, payment_method, payment_status, online_status FROM online_orders WHERE order_id = $1 AND tracking_token = $2',
      [orderId, token.trim()],
    );
    const order = matches[0];
    if (!order) throw new NotFoundException('Order not found');
    if (order.payment_method !== 'online_gateway' || order.payment_status !== 'pending' || order.online_status !== 'awaiting_payment') {
      throw new BadRequestException('This order is not awaiting an online payment');
    }
    if (!Number.isSafeInteger(order.total_paise) || order.total_paise <= 0) throw new BadRequestException('Invalid order amount');
    const { client, keyId, mode } = await this.accounts.resolveEnabledClient(order.tenant_id,order.outlet_id);
    if (mode !== 'test') throw new ServiceUnavailableException('Live checkout is not available');

    const attempt = await this.db.transaction(async (manager) => {
      const rows = await manager.query('SELECT id, tenant_id, outlet_id, total_paise, payment_method, payment_status, online_status FROM online_orders WHERE id = $1 FOR UPDATE', [order.id]);
      const current = rows[0];
      if (!current || current.tenant_id !== order.tenant_id || current.total_paise !== order.total_paise || current.payment_method !== 'online_gateway' || current.payment_status !== 'pending' || current.online_status !== 'awaiting_payment') throw new ConflictException('Order changed; refresh and try again');
      const previous = await manager.query('SELECT key_id, amount_paise, razorpay_order_id, state FROM razorpay_test_orders WHERE online_order_id = $1', [order.id]);
      if (previous.length) {
        const saved = previous[0];
        if (saved.key_id !== keyId || saved.amount_paise !== order.total_paise) throw new ConflictException('Payment configuration changed; contact the restaurant');
        if (saved.state !== 'created' || !saved.razorpay_order_id) throw new ConflictException('Payment creation is being reconciled; contact the restaurant');
        return saved.razorpay_order_id as string;
      }
      const posOrders = await manager.query('SELECT id, paid_paise, status FROM orders WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [orderId, order.tenant_id]);
      if (!posOrders.length || posOrders[0].paid_paise !== 0 || ['settled', 'void'].includes(posOrders[0].status)) throw new ConflictException('POS bill is not eligible for a test payment');
      await manager.query("UPDATE online_orders SET payment_mode = 'test' WHERE id = $1 AND tenant_id = $2", [order.id, order.tenant_id]);
      await manager.query("UPDATE orders SET payment_mode = 'test' WHERE id = $1 AND tenant_id = $2", [orderId, order.tenant_id]);
      await manager.query("INSERT INTO razorpay_test_orders (online_order_id, tenant_id, key_id, amount_paise, state) VALUES ($1, $2, $3, $4, 'creating')", [order.id, order.tenant_id, keyId, order.total_paise]);
      return null;
    });
    if (attempt) return { keyId, razorpayOrderId: attempt, amount: order.total_paise, currency: 'INR', orderId };
    // A timeout may have created an order at Razorpay. Keep the reservation for manual
    // reconciliation instead of retrying and risking a second chargeable order.
    const created = await client.createOrder(order.total_paise, `hws_${order.id.replace(/-/g, '')}`);
    if (!/^order_[A-Za-z0-9]+$/.test(created.id) || created.amount !== order.total_paise || created.currency !== 'INR') throw new ServiceUnavailableException('Unexpected gateway response; payment creation requires reconciliation');
    await this.db.query("UPDATE razorpay_test_orders SET razorpay_order_id = $1, state = 'created', updated_at = now() WHERE online_order_id = $2 AND state = 'creating'", [created.id, order.id]);
    return { keyId, razorpayOrderId: created.id, amount: order.total_paise, currency: 'INR', orderId };
  }

  async verify(orderId: string, token: string, paymentId: string, signature: string, evidenceOnly = false) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId) || typeof token !== 'string' || !token.trim()) throw new NotFoundException('Order not found');
    if (typeof paymentId !== 'string' || typeof signature !== 'string') throw new BadRequestException('Invalid payment details');
    const rows = await this.db.query(`SELECT o.id, o.tenant_id, o.outlet_id, o.total_paise, o.payment_method, o.payment_status, o.online_status,
      a.key_id, a.amount_paise, a.razorpay_order_id, a.state
      FROM online_orders o JOIN razorpay_test_orders a ON a.online_order_id = o.id AND a.tenant_id = o.tenant_id
      WHERE o.order_id = $1 AND o.tracking_token = $2`, [orderId, token.trim()]);
    const order = rows[0];
    if (!order) throw new NotFoundException('Order not found');
    const awaiting = order.payment_status === 'pending' && order.online_status === 'awaiting_payment';
    const alreadyConfirmed = order.payment_status === 'confirmed' && ['pending', 'accepted', 'preparing', 'ready', 'completed'].includes(order.online_status);
    if (order.payment_method !== 'online_gateway' || (!awaiting && !alreadyConfirmed) || order.state !== 'created' || !order.razorpay_order_id || order.amount_paise !== order.total_paise) throw new ConflictException('Order is not eligible for payment verification');
    const { client, keyId, mode } = await this.accounts.resolveEnabledClient(order.tenant_id,order.outlet_id);
    if (mode !== 'test' || keyId !== order.key_id) throw new ServiceUnavailableException('Test payment account is unavailable');
    client.verifyCheckoutSignature(order.razorpay_order_id, paymentId, signature);
    await client.assertCapturedPayment(paymentId, order.razorpay_order_id, order.amount_paise);
    await this.db.transaction(async (manager) => {
      const locked = await manager.query(`SELECT o.id FROM online_orders o JOIN razorpay_test_orders a ON a.online_order_id = o.id AND a.tenant_id = o.tenant_id
        WHERE o.id = $1 AND o.tenant_id = $2 AND o.total_paise = $3 AND o.payment_method = 'online_gateway'
        AND ((o.payment_status = 'pending' AND o.online_status = 'awaiting_payment') OR (o.payment_status = 'confirmed' AND o.online_status IN ('pending','accepted','preparing','ready','completed'))) AND a.state = 'created'
        AND a.key_id = $4 AND a.razorpay_order_id = $5 AND a.amount_paise = $3 FOR UPDATE OF o`,
      [order.id, order.tenant_id, order.amount_paise, keyId, order.razorpay_order_id]);
      if (!locked.length) throw new ConflictException('Order changed during payment verification');
      const previous = await manager.query('SELECT razorpay_payment_id FROM razorpay_test_payment_evidence WHERE online_order_id = $1', [order.id]);
      if (previous.length) {
        if (previous[0].razorpay_payment_id !== paymentId) throw new ConflictException('Another payment is already recorded for this order');
        return;
      }
      if (alreadyConfirmed) throw new ConflictException('Confirmed order has no matching payment evidence');
      await manager.query(`INSERT INTO razorpay_test_payment_evidence
        (online_order_id, tenant_id, razorpay_order_id, razorpay_payment_id, amount_paise, currency)
        VALUES ($1, $2, $3, $4, $5, 'INR')`, [order.id, order.tenant_id, order.razorpay_order_id, paymentId, order.amount_paise]);
    });
    if (!evidenceOnly && this.verifiedConfirmation) {
      const result = await this.verifiedConfirmation.confirm(order.id, order.tenant_id);
      return { verified: true, appliedToOrder: true, deduplicated: result.deduplicated };
    }
    if (!evidenceOnly && process.env.NODE_ENV === 'test' && process.env.RAZORPAY_TEST_CONFIRMATION_ENABLED === 'true') {
      const result = await this.confirmation.confirm(order.id, order.tenant_id);
      return { verified: true, appliedToOrder: true, deduplicated: result.deduplicated };
    }
    // Test funds never settle a real POS bill.
    return { verified: true, appliedToOrder: false }; 
  }
}
