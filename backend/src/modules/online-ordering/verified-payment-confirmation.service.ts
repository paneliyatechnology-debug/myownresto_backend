import { ConflictException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditLogEntity } from '../auth/entities/audit-log.entity';
import { KotEntity } from '../kot/entities/kot.entity';
import { KdsGateway } from '../kot/kds.gateway';
import { KotService } from '../kot/kot.service';
import { OrderEntity } from '../orders/entities/order.entity';
import { RazorpayAccountService } from '../payments/razorpay-account.service';
import { PaymentsService } from '../payments/payments.service';

@Injectable()
export class VerifiedPaymentConfirmationService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private flushing = false;
  constructor(private readonly db: DataSource, private readonly accounts: RazorpayAccountService, private readonly payments: PaymentsService, private readonly kitchen: KotService, private readonly gateway: KdsGateway) {}
  onModuleInit() { this.timer = setInterval(() => void this.flushNotifications(), 5000); this.timer.unref(); }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async confirm(onlineId: string, tenantId: string) {
    const rows = await this.db.query(`SELECT o.order_id, o.outlet_id, o.total_paise, o.payment_mode, e.razorpay_payment_id, e.razorpay_order_id, e.amount_paise, e.currency, a.key_id
      FROM online_orders o JOIN razorpay_test_payment_evidence e ON e.online_order_id=o.id AND e.tenant_id=o.tenant_id
      JOIN razorpay_test_orders a ON a.online_order_id=o.id AND a.tenant_id=o.tenant_id AND a.razorpay_order_id=e.razorpay_order_id AND a.amount_paise=e.amount_paise AND a.state='created'
      WHERE o.id=$1 AND o.tenant_id=$2`, [onlineId, tenantId]);
    const e = rows[0];
    if (!e) throw new NotFoundException('Verified payment evidence not found');
    if (e.payment_mode !== 'test' || e.currency !== 'INR' || e.amount_paise !== e.total_paise || !/^rzp_test_[A-Za-z0-9]+$/.test(e.key_id)) throw new ConflictException('Payment evidence does not match the order');
    const { client, keyId, mode } = await this.accounts.resolveEnabledClient(tenantId,e.outlet_id);
    if (mode !== 'test' || keyId !== e.key_id) throw new ConflictException('The original test payment account is unavailable');
    await client.assertCapturedPayment(e.razorpay_payment_id, e.razorpay_order_id, e.amount_paise);
    const result = await this.db.transaction(async manager => {
      const locked = await manager.query('SELECT * FROM online_orders WHERE id=$1 AND tenant_id=$2 FOR UPDATE', [onlineId, tenantId]);
      const online = locked[0];
      if (!online || online.order_id !== e.order_id || online.outlet_id !== e.outlet_id || online.total_paise !== e.amount_paise || online.payment_mode !== 'test' || online.payment_method !== 'online_gateway') throw new ConflictException('Order changed during payment verification');
      const prior = await manager.query('SELECT payment_id, gateway_payment_id FROM online_payment_confirmations WHERE online_order_id=$1 AND tenant_id=$2', [onlineId, tenantId]);
      if (prior.length) {
        if (prior[0].gateway_payment_id !== e.razorpay_payment_id) throw new ConflictException('A different payment has already been confirmed');
        const tickets = await manager.query('SELECT kot_id FROM kitchen_notification_outbox WHERE tenant_id=$1 AND kot_id IN (SELECT id FROM kots WHERE order_id=$2 AND tenant_id=$1)', [tenantId, e.order_id]);
        return { paymentId: prior[0].payment_id, kotIds: tickets.map((t: any) => t.kot_id), deduplicated: true };
      }
      if (online.online_status !== 'awaiting_payment' || online.payment_status !== 'pending') throw new ConflictException('Order is not awaiting payment');
      const order = await manager.findOne(OrderEntity, { where: { id: e.order_id, tenantId, outletId: e.outlet_id }, lock: { mode: 'pessimistic_write' } });
      if (!order || order.paymentMode !== 'test' || order.totalPaise !== e.amount_paise) throw new ConflictException('POS order does not match payment');
      const payment = await this.payments.recordVerifiedTestCapture(manager, order, e.razorpay_payment_id, e.amount_paise);
      if (online.kot_created) throw new ConflictException('Kitchen order requires reconciliation');
      // Payment and kitchen acceptance are separate. The POS dispatches once on acceptance.
      await manager.query("UPDATE online_orders SET payment_status='confirmed', online_status='pending', updated_at=now() WHERE id=$1 AND tenant_id=$2", [onlineId, tenantId]);
      order.paidPaise = payment.amountPaise;
      await manager.save(OrderEntity, order);
      await manager.query('INSERT INTO online_payment_confirmations (online_order_id, tenant_id, payment_id, gateway_payment_id) VALUES ($1,$2,$3,$4)', [onlineId, tenantId, payment.id, e.razorpay_payment_id]);
      await manager.save(AuditLogEntity, manager.create(AuditLogEntity, { tenantId, outletId: e.outlet_id, action: 'payment.test_confirmed', resource: 'payment', resourceId: payment.id, metadata: { paymentMode: 'test', amountPaise: e.amount_paise } }));
      return { paymentId: payment.id, kotIds: [], deduplicated: false };
    });
    void this.flushNotifications();
    return result;
  }

  async flushNotifications() {
    if (this.flushing || !this.gateway.server) return;
    this.flushing = true;
    try {
      const rows = await this.db.query('SELECT kot_id, tenant_id FROM kitchen_notification_outbox WHERE delivered_at IS NULL ORDER BY created_at LIMIT 100');
      for (const row of rows) {
        const kot = await this.db.getRepository(KotEntity).findOne({ where: { id: row.kot_id, tenantId: row.tenant_id } });
        if (!kot) continue;
        this.gateway.emitKotEvent('kot.created', kot);
        await this.db.query('UPDATE kitchen_notification_outbox SET delivered_at=now() WHERE kot_id=$1 AND tenant_id=$2 AND delivered_at IS NULL', [row.kot_id, row.tenant_id]);
      }
    } catch { /* Keep undelivered notifications for retry. */ }
    finally { this.flushing = false; }
  }
}
