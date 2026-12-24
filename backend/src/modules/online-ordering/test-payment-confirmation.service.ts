import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditLogEntity } from '../auth/entities/audit-log.entity';
import { OrderEntity } from '../orders/entities/order.entity';
import { PaymentEntity, PaymentMethod } from '../payments/entities/payment.entity';
import { OnlineOrderEntity } from './online-ordering.module';

/** Applies test gateway evidence only in an explicitly enabled, isolated test environment. */
@Injectable()
export class TestPaymentConfirmationService {
  constructor(private readonly db: DataSource) {}

  async confirm(onlineOrderId: string, tenantId: string) {
    if (process.env.NODE_ENV !== 'test' || process.env.RAZORPAY_TEST_CONFIRMATION_ENABLED !== 'true') {
      throw new ServiceUnavailableException('Test payment confirmation requires an isolated test environment');
    }
    return this.db.transaction(async manager => {
      const order = await manager.findOne(OnlineOrderEntity, { where: { id: onlineOrderId, tenantId }, lock: { mode: 'pessimistic_write' } });
      if (!order) throw new NotFoundException('Order not found');
      const matches = await manager.query(`SELECT e.razorpay_payment_id, e.razorpay_order_id, e.amount_paise, e.currency
        FROM razorpay_test_payment_evidence e JOIN razorpay_test_orders a ON a.online_order_id = e.online_order_id
          AND a.tenant_id = e.tenant_id AND a.razorpay_order_id = e.razorpay_order_id AND a.amount_paise = e.amount_paise
        WHERE e.online_order_id = $1 AND e.tenant_id = $2 AND a.state = 'created'`, [order.id, tenantId]);
      const evidence = matches[0];
      if (!evidence || evidence.currency !== 'INR' || evidence.amount_paise !== order.totalPaise || order.paymentMethod !== 'online_gateway') throw new ConflictException('Matching verified payment evidence is required');
      const idempotencyKey = `razorpay-test:${evidence.razorpay_payment_id}`;
      const prior = await manager.findOne(PaymentEntity, { where: { tenantId, idempotencyKey } });
      if (prior) {
        if (prior.orderId !== order.orderId || prior.amountPaise !== evidence.amount_paise || prior.status !== 'captured') throw new ConflictException('Conflicting payment record');
        return { paymentId: prior.id, deduplicated: true };
      }
      if (order.onlineStatus !== 'awaiting_payment' || order.paymentStatus !== 'pending') throw new ConflictException('Order is not awaiting payment');
      const posOrder = await manager.findOne(OrderEntity, { where: { id: order.orderId, tenantId, outletId: order.outletId }, lock: { mode: 'pessimistic_write' } });
      if (!posOrder || posOrder.status === 'void' || posOrder.status === 'settled' || posOrder.totalPaise !== evidence.amount_paise || posOrder.paidPaise !== 0) throw new ConflictException('POS bill is not eligible for confirmation');
      const payment = await manager.save(PaymentEntity, manager.create(PaymentEntity, {
        tenantId, outletId: order.outletId, orderId: order.orderId, method: 'online_gateway' as PaymentMethod, provider: 'razorpay_test', paymentMode: 'test',
        amountPaise: evidence.amount_paise, status: 'captured', providerRef: evidence.razorpay_payment_id, idempotencyKey,
      }));
      order.paymentStatus = 'confirmed';
      order.onlineStatus = 'pending';
      posOrder.paidPaise = evidence.amount_paise;
      posOrder.paymentMode = 'test';
      order.paymentMode = 'test';
      await manager.save(OrderEntity, posOrder);
      await manager.save(OnlineOrderEntity, order);
      await manager.save(AuditLogEntity, manager.create(AuditLogEntity, {
        tenantId, outletId: order.outletId, action: 'payment.test_captured', resource: 'payment', resourceId: payment.id,
        metadata: { amountPaise: evidence.amount_paise, provider: 'razorpay_test' },
      }));
      return { paymentId: payment.id, deduplicated: false };
    });
  }
}
