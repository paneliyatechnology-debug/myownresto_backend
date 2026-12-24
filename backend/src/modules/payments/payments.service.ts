import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import { And, DataSource, EntityManager, LessThan, MoreThanOrEqual, Repository } from 'typeorm';
import { orderView } from '../orders/order-response';
import { assertPaise } from '../../common/money.util';
import { AccountingService } from '../accounting/accounting.module';
import { PermissionKey } from '../auth/constants/permissions.constant';
import { AuthenticatedUser } from '../auth/decorators/auth.decorators';
import { AuditLogService } from '../auth/services/audit-log.service';
import { AuditLogEntity } from '../auth/entities/audit-log.entity';
import { OrderEntity } from '../orders/entities/order.entity';
import { TableEntity } from '../orders/entities/table.entity';
import { OrdersGateway } from '../realtime/orders.gateway';
import { PaymentEntity, PaymentMethod } from './entities/payment.entity';
import { PaymentProvider, RazorpaySandboxAdapter } from './payment-provider.interface';

export interface CapturePaymentInput {
  orderId: string;
  method: PaymentMethod;
  amountPaise: number;
  tenderedPaise?: number;
  changeReturnedPaise?: number;
  changeAction?: 'returned' | 'pending' | 'wallet';
  terminalId?: string;
  idempotencyKey?: string;
}

@Injectable()
export class PaymentsService {
  private readonly provider: PaymentProvider;

  constructor(
    @InjectRepository(PaymentEntity)
    private readonly paymentRepo: Repository<PaymentEntity>,
    @InjectRepository(OrderEntity)
    private readonly orderRepo: Repository<OrderEntity>,
    @InjectRepository(TableEntity)
    private readonly tableRepo: Repository<TableEntity>,
    private readonly auditLogService: AuditLogService,
    @Optional() private readonly dataSource?: DataSource,
    @Optional() private readonly accountingService?: AccountingService,
    @Optional() private readonly ordersGateway?: OrdersGateway,
  ) {
    this.provider = new RazorpaySandboxAdapter();
  }

  private async assertManualPaymentAllowed(tenantId: string, orderId: string, connection = this.dataSource as DataSource | EntityManager) {
    if (!connection) throw new ServiceUnavailableException('Payment verification is unavailable');
    const rows = await connection.query(
      `SELECT id FROM online_orders WHERE tenant_id = $1 AND order_id = $2 AND payment_method = 'online_gateway' LIMIT 1`,
      [tenantId, orderId],
    );
    if (rows.length) throw new BadRequestException('Online gateway orders require verified gateway payment');
  }

  /** Internal operation: caller must verify gateway evidence and hold the order lock. */
  async recordVerifiedTestCapture(manager: EntityManager, order: OrderEntity, paymentRef: string, amountPaise: number) {
    if (order.paymentMode !== 'test' || order.totalPaise !== amountPaise || order.paidPaise !== 0 || ['void', 'settled'].includes(order.status)) throw new BadRequestException('Test order is not eligible for payment confirmation');
    const idempotencyKey = `razorpay-test:${paymentRef}`;
    const existing = await manager.findOne(PaymentEntity, { where: { tenantId: order.tenantId, idempotencyKey } });
    if (existing) {
      if (existing.orderId !== order.id || existing.outletId !== order.outletId || existing.amountPaise !== amountPaise || existing.paymentMode !== 'test' || existing.provider !== 'razorpay_test' || existing.status !== 'captured' || existing.providerRef !== paymentRef) throw new BadRequestException('Conflicting payment record');
      return existing;
    }
    return manager.save(PaymentEntity, manager.create(PaymentEntity, {
      tenantId: order.tenantId, outletId: order.outletId, orderId: order.id,
      method: 'online_gateway' as PaymentMethod, provider: 'razorpay_test', paymentMode: 'test',
      amountPaise, status: 'captured', providerRef: paymentRef, idempotencyKey,
    }));
  }

  async createDynamicUpiQr(_actor: AuthenticatedUser, _orderId: string, _amountPaise?: number) {
    // The existing adapter emits a placeholder VPA and has no payment confirmation.
    // Never return it as a real merchant QR.
    throw new ServiceUnavailableException('Live UPI QR payments are not configured for this outlet. Use another verified payment method.');
  }

  /** Collect a physical cash payment against the current server balance (full, partial, or with round-off waive). */
  async collectCashDue(
    actor: AuthenticatedUser,
    input: {
      orderId: string;
      amountPaise: number;
      tenderedPaise: number;
      idempotencyKey: string;
      changeReturnedPaise?: number;
      allowPartial?: boolean;
      waiveShortfall?: boolean;
      expectedVersion?: number;
      expectedDuePaise?: number;
    },
  ) {
    if (!this.dataSource) throw new ServiceUnavailableException('Payment processing is unavailable');
    if (!input || typeof input.orderId !== 'string' || typeof input.idempotencyKey !== 'string' || !/^[a-zA-Z0-9:_-]{16,100}$/.test(input.idempotencyKey)) throw new BadRequestException('Invalid payment request');
    if (input.allowPartial && input.waiveShortfall) throw new BadRequestException('Choose either partial payment or waive shortfall, not both');
    if (input.waiveShortfall && (!Array.isArray(actor.permissions) || !actor.permissions.includes(PermissionKey.GIVE_DISCOUNT))) {
      throw new ForbiddenException('Missing give_discount permission to waive remaining balance');
    }
    if (!Number.isSafeInteger(input.amountPaise) || !Number.isSafeInteger(input.tenderedPaise) || input.amountPaise > 2147483647 || input.tenderedPaise > 2147483647) throw new BadRequestException('Invalid cash amount');
    if (input.amountPaise <= 0 || input.tenderedPaise < input.amountPaise) throw new BadRequestException('Cash received must cover the amount due');
    const returned = input.changeReturnedPaise ?? 0;
    if (!Number.isSafeInteger(returned) || returned < 0 || returned > input.tenderedPaise - input.amountPaise) throw new BadRequestException('Invalid change returned');
    const result = await this.dataSource.transaction(async (manager) => {
      const order = await manager.findOne(OrderEntity, { where: { id: input.orderId, tenantId: actor.tenantId, outletId: actor.outletId }, lock: { mode: 'pessimistic_write' } });
      if (!order) throw new NotFoundException('Order not found for this outlet');
      const prior = await manager.findOne(PaymentEntity, { where: { tenantId: actor.tenantId, idempotencyKey: input.idempotencyKey } });
      if (prior) {
        if (prior.orderId !== order.id || prior.outletId !== actor.outletId || prior.method !== 'cash' || prior.amountPaise !== input.amountPaise || prior.tenderedPaise !== input.tenderedPaise || Number(prior.metadata?.initialChangeReturnedPaise ?? 0) !== returned) throw new BadRequestException('Payment request conflicts with an earlier payment');
        return { payment: prior, order, deduplicated: true };
      }
      const gateway = await manager.query(`SELECT id FROM online_orders WHERE tenant_id=$1 AND order_id=$2 AND payment_method='online_gateway' LIMIT 1`, [actor.tenantId, order.id]);
      if (gateway.length) throw new BadRequestException('Online gateway orders require verified gateway payment');
      if (order.paymentMode === 'test') throw new BadRequestException('Test orders cannot be settled with live cash');
      if (['void', 'settled'].includes(order.status)) throw new BadRequestException('Order is not payable');
      const due = order.totalPaise - order.paidPaise;
      this.checkReviewedBill(order, input.expectedVersion, input.expectedDuePaise);
      const flexibleMode = Boolean(input.allowPartial || input.waiveShortfall);
      if (due <= 0 || (!flexibleMode && input.amountPaise !== due) || (flexibleMode && input.amountPaise > due)) {
        throw new BadRequestException('Balance changed. Refresh the order before accepting payment.');
      }
      const appliedPaise = input.amountPaise;
      const waivedPaise = input.waiveShortfall ? due - appliedPaise : 0;
      const isSettling = appliedPaise === due || Boolean(input.waiveShortfall);
      const isPartial = !isSettling;
      const payment = await manager.save(
        PaymentEntity,
        manager.create(PaymentEntity, {
          tenantId: actor.tenantId,
          outletId: actor.outletId,
          orderId: order.id,
          method: 'cash',
          provider: 'manual',
          paymentMode: 'live',
          amountPaise: appliedPaise,
          tenderedPaise: input.tenderedPaise,
          changePaise: input.tenderedPaise - appliedPaise,
          status: 'captured',
          idempotencyKey: input.idempotencyKey,
          metadata: {
            cashDueCollection: true,
            partial: isPartial,
            waivedPaise,
            originalDuePaise: due,
            initialChangeReturnedPaise: returned,
            changeReturnedPaise: returned,
            changeReturns: returned ? [{ amountPaise: returned, userId: actor.userId, at: new Date().toISOString(), key: input.idempotencyKey }] : [],
          },
        }),
      );
      if (waivedPaise > 0) {
        order.roundOffPaise = (order.roundOffPaise ?? 0) - waivedPaise;
        order.totalPaise = Math.max(0, order.totalPaise - waivedPaise);
      }
      order.paidPaise += appliedPaise;
      if (isSettling) {
        order.status = 'settled';
      }
      await manager.save(OrderEntity, order);
      if (isSettling && order.tableId) {
        await manager.update(TableEntity, { id: order.tableId, tenantId: actor.tenantId, outletId: actor.outletId, activeOrderId: order.id }, { status: 'free', activeOrderId: null, mergedIntoTableId: null });
      }
      await manager.save(
        AuditLogEntity,
        manager.create(AuditLogEntity, {
          tenantId: actor.tenantId,
          outletId: actor.outletId,
          userId: actor.userId,
          deviceId: actor.deviceId ?? null,
          action: 'payment.cash_due_collected',
          resource: 'order',
          resourceId: order.id,
          metadata: { amountPaise: appliedPaise, waivedPaise, partial: isPartial, paymentId: payment.id, changeReturnedPaise: returned },
        }),
      );
      return { payment, order, deduplicated: false };
    });
    if (!result.deduplicated) this.notifyPayment(result.order, actor.name);
    return result;
  }

  async cashChangeHistory(actor: AuthenticatedUser, orderId: string) {
    const order = await this.orderRepo.findOne({ where: { id: orderId, tenantId: actor.tenantId, outletId: actor.outletId } });
    if (!order) throw new NotFoundException('Order not found');
    const payments = await this.paymentRepo.find({ where: { orderId, tenantId: actor.tenantId, outletId: actor.outletId, method: 'cash' }, order: { createdAt: 'DESC' } });
    return payments
      .filter((p) => p.metadata?.cashDueCollection === true || p.changePaise > 0)
      .map((p) => ({
        id: p.id,
        amountPaise: p.amountPaise,
        tenderedPaise: p.tenderedPaise,
        changePaise: p.changePaise,
        returnedPaise: Number(p.metadata?.changeReturnedPaise ?? 0),
        returns: p.metadata?.changeReturns ?? [],
        createdAt: p.createdAt,
      }));
  }

  async recordCashChange(actor: AuthenticatedUser, paymentId: string, amountPaise: number, key: string) {
    if (!this.dataSource) throw new ServiceUnavailableException('Payment processing is unavailable');
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0 || typeof key !== 'string' || !/^[a-zA-Z0-9:_-]{16,100}$/.test(key)) throw new BadRequestException('Invalid change return');
    return this.dataSource.transaction(async (manager) => {
      const payment = await manager.findOne(PaymentEntity, { where: { id: paymentId, tenantId: actor.tenantId, outletId: actor.outletId }, lock: { mode: 'pessimistic_write' } });
      if (!payment || payment.method !== 'cash' || (payment.metadata?.cashDueCollection !== true && payment.changePaise <= 0)) {
        throw new NotFoundException('Cash payment not found');
      }
      const events = Array.isArray(payment.metadata?.changeReturns) ? payment.metadata.changeReturns as Array<{ key: string; amountPaise: number }> : [];
      const previous = events.find((event) => event.key === key);
      if (previous) { if (previous.amountPaise !== amountPaise) throw new BadRequestException('Change return conflicts with prior request'); return { payment, deduplicated: true }; }
      const returned = Number(payment.metadata?.changeReturnedPaise ?? 0);
      if (!Number.isSafeInteger(returned) || returned < 0 || amountPaise > payment.changePaise - returned) throw new BadRequestException('Change returned exceeds remaining change');
      payment.metadata = { ...(payment.metadata || {}), changeReturnedPaise: returned + amountPaise, changeReturns: [...events, { key, amountPaise, userId: actor.userId, at: new Date().toISOString() }] };
      await manager.save(PaymentEntity, payment);
      await manager.save(AuditLogEntity, manager.create(AuditLogEntity, { tenantId: actor.tenantId, outletId: actor.outletId, userId: actor.userId, deviceId: actor.deviceId ?? null, action: 'payment.change_returned', resource: 'payment', resourceId: payment.id, metadata: { amountPaise, key } }));
      return { payment, deduplicated: false };
    });
  }

  async capturePayment(actor: AuthenticatedUser, input: CapturePaymentInput) {
    const { payments, order, deduplicated } = await this.captureBatch(actor, input.orderId, [input], false);
    return { payment: payments[0], order, deduplicated };
  }

  async settleOrderSplits(actor: AuthenticatedUser, input: {
    orderId: string;
    expectedVersion?: number;
    splits: Omit<CapturePaymentInput, 'orderId'>[];
  }, syncJournalSeparately = false) {
    const result = await this.captureBatch(actor, input.orderId, input.splits, true, input.expectedVersion);
    if (!syncJournalSeparately && this.accountingService && !result.deduplicated) {
      await this.syncSaleJournal(actor, result.order.id);
    }
    return result;
  }

  // Compare under the order lock, after exact retries and before any tender is applied.
  private checkReviewedBill(order: OrderEntity, version?: number, due?: number) {
    if ((version !== undefined && version !== order.version) ||
        (due !== undefined && due !== order.totalPaise - order.paidPaise)) {
      throw new ConflictException('Bill changed. Review the updated items and total before collecting payment.');
    }
  }

  private async captureBatch(actor: AuthenticatedUser, orderId: string,
    splits: Omit<CapturePaymentInput, 'orderId'>[], full: boolean, expectedVersion?: number) {
    if (!this.dataSource) throw new ServiceUnavailableException('Payment verification is unavailable');
    if (!Array.isArray(splits) || !splits.length) throw new BadRequestException('At least one payment split is required');
    const inputs = splits.map(split => {
      assertPaise(split.amountPaise, 'amountPaise');
      if (split.amountPaise <= 0 || !['cash','card','upi','wallet'].includes(split.method)) {
        throw new BadRequestException('Invalid payment amount or method');
      }
      return { ...split, idempotencyKey: split.idempotencyKey || crypto.randomUUID() };
    });
    if (new Set(inputs.map(i => i.idempotencyKey)).size !== inputs.length) {
      throw new BadRequestException('Duplicate payment split');
    }
    const total = inputs.reduce((sum, i) => sum + i.amountPaise, 0);
    const result = await this.dataSource.transaction(async manager => {
      const scope = { tenantId: actor.tenantId, outletId: actor.outletId };
      const orders = manager.getRepository(OrderEntity);
      const payments = manager.getRepository(PaymentEntity);
      // Different tills generate different keys. Serialize on the bill before reading its balance.
      const order = await orders.findOne({ where: { ...scope, id: orderId }, lock: { mode: 'pessimistic_write' } });
      if (!order) throw new NotFoundException('Order not found');
      const prior: PaymentEntity[] = [];
      for (const input of inputs) {
        const existing = await payments.findOne({ where: { tenantId: actor.tenantId, idempotencyKey: input.idempotencyKey } });
        if (!existing) continue;
        if (existing.orderId !== order.id || existing.outletId !== actor.outletId ||
            existing.method !== input.method || existing.amountPaise !== input.amountPaise ||
            existing.tenderedPaise !== (input.tenderedPaise ?? null) || existing.status !== 'captured') {
          throw new ConflictException('Payment request conflicts with an earlier payment');
        }
        prior.push(existing);
      }
      if (prior.length) {
        if (prior.length !== inputs.length || (full && order.status !== 'settled')) throw new ConflictException('Payment splits changed');
        return { order, payments: prior, deduplicated: true };
      }
      if (order.status === 'void' || order.paymentMode === 'test') throw new BadRequestException('Cannot pay a voided or test order');
      const due = order.totalPaise - order.paidPaise;
      if (order.status === 'settled' || due <= 0) throw new ConflictException('Order is already settled. Do not collect payment again.');
      this.checkReviewedBill(order, expectedVersion);
      if (total > due) throw new ConflictException('Payment exceeds remaining due. Refresh the bill.');
      if (full && total < due) throw new ConflictException('Split total is less than remaining due. Refresh the bill.');
      await this.assertManualPaymentAllowed(actor.tenantId, order.id, manager);
      const captured: PaymentEntity[] = [];
      for (const input of inputs) {
        const payment = await this.saveSplit(payments, actor, order, input);
        captured.push(payment);
        await manager.save(AuditLogEntity, manager.create(AuditLogEntity, {
          ...scope, userId: actor.userId, deviceId: actor.deviceId ?? null,
          action: 'payment.captured', resource: 'payment', resourceId: payment.id,
          metadata: { method: input.method, amountPaise: input.amountPaise },
        }));
      }
      const saved = await this.applyCapturedAmount(order, total, actor.name, manager);
      return { order: saved, payments: captured, deduplicated: false };
    });
    if (!result.deduplicated) this.notifyPayment(result.order, actor.name);
    return result;
  }

  private async saveSplit(payments: Repository<PaymentEntity>, actor: AuthenticatedUser, order: OrderEntity,
    input: Omit<CapturePaymentInput, 'orderId'> & { idempotencyKey: string }) {
    const { idempotencyKey } = input;
    let changePaise = 0;
    let changeReturnedPaise = 0;
    let providerRef: string | null = null;
    let providerName = 'manual';

    if (input.method === 'cash') {
      const tendered = input.tenderedPaise ?? input.amountPaise;
      assertPaise(tendered, 'tenderedPaise');
      if (tendered < input.amountPaise) {
        throw new BadRequestException('tenderedPaise cannot be less than amountPaise');
      }
      changePaise = tendered - input.amountPaise;
      if (changePaise > 0) {
        if (input.changeReturnedPaise !== undefined) {
          if (!Number.isSafeInteger(input.changeReturnedPaise) || input.changeReturnedPaise < 0 || input.changeReturnedPaise > changePaise) {
            throw new BadRequestException('Invalid changeReturnedPaise');
          }
          changeReturnedPaise = input.changeReturnedPaise;
        } else if (input.changeAction === 'returned' || input.changeAction === 'wallet') {
          changeReturnedPaise = changePaise;
        }
      }
    } else if (input.method === 'card') {
      const edc = await this.provider.chargeEdcStub(
        input.amountPaise,
        input.terminalId || 'EDC-01',
      );
      providerRef = edc.providerRef;
      providerName = this.provider.name;
    }

    const paymentMetadata =
      input.method === 'cash' && changePaise > 0
        ? {
            cashDueCollection: true,
            changeAction: input.changeAction ?? (changeReturnedPaise >= changePaise ? 'returned' : 'pending'),
            initialChangeReturnedPaise: changeReturnedPaise,
            changeReturnedPaise,
            changeReturns:
              changeReturnedPaise > 0
                ? [{ amountPaise: changeReturnedPaise, userId: actor.userId, at: new Date().toISOString(), key: idempotencyKey }]
                : [],
          }
        : null;

    const payment = await payments.save(
      payments.create({
        tenantId: actor.tenantId,
        outletId: actor.outletId,
        orderId: order.id,
        method: input.method,
        provider: providerName,
        amountPaise: input.amountPaise,
        tenderedPaise: input.tenderedPaise ?? null,
        changePaise,
        status: 'captured',
        providerRef,
        idempotencyKey,
        metadata: paymentMetadata,
      }),
    );

    return payment;
  }

  // Rebuild the journal from captured payments. Cashiers cannot supply accounting lines.
  async syncSaleJournal(actor: AuthenticatedUser, sourceId: unknown) {
    if (typeof sourceId !== 'string' || !sourceId || sourceId.length > 80) {
      throw new BadRequestException('Invalid sale reference');
    }
    const scope = { tenantId: actor.tenantId, outletId: actor.outletId };
    const byId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sourceId)
      ? await this.orderRepo.findOne({ where: { ...scope, id: sourceId } }) : null;
    const order = byId ?? await this.orderRepo.findOne({ where: { ...scope, clientOrderId: sourceId } });
    if (!order) throw new NotFoundException('Order not found');
    if (order.status !== 'settled' || order.paymentMode === 'test') {
      throw new BadRequestException('Only a settled live sale can be reconciled.');
    }
    const payments = await this.paymentRepo.find({ where: { ...scope, orderId: order.id, status: 'captured' } });
    if (!payments.length || payments.reduce((sum, p) => sum + p.amountPaise, 0) !== order.paidPaise) {
      throw new BadRequestException('Payment totals do not match the order.');
    }
    const posted = await this.postSettlementJournal(actor, order, payments);
    if (!posted) throw new BadRequestException('Accounting unavailable');
    return { journal: { id: posted.journal.id } };
  }

  private async postSettlementJournal(
    actor: AuthenticatedUser,
    order: OrderEntity,
    payments: PaymentEntity[],
  ) {
    if (!this.accountingService) return;
    const methodCodeMap: Record<PaymentMethod, string> = {
      cash: '1002',
      upi: '1020',
      card: '1021',
      wallet: '2100',
      online_gateway: '1010',
    };
    const lines: Array<{ accountCode: string; debitPaise: number; creditPaise: number; memo: string }> = [];
    for (const p of payments) {
      lines.push({
        accountCode: methodCodeMap[p.method] || '1002',
        debitPaise: p.amountPaise,
        creditPaise: 0,
        memo: `${p.method.toUpperCase()} settlement`,
      });
    }
    if (order.discountPaise > 0) {
      lines.push({
        accountCode: '4090',
        debitPaise: order.discountPaise,
        creditPaise: 0,
        memo: 'Sales discounts',
      });
    }
    const netRevenue = Math.max(
      0,
      order.totalPaise + order.discountPaise - order.gstPaise - order.serviceChargePaise,
    );
    if (netRevenue > 0) {
      lines.push({ accountCode: '4001', debitPaise: 0, creditPaise: netRevenue, memo: 'F&B revenue' });
    }
    if (order.cgstPaise > 0) {
      lines.push({ accountCode: '2201', debitPaise: 0, creditPaise: order.cgstPaise, memo: 'Output CGST' });
    }
    if (order.sgstPaise > 0) {
      lines.push({ accountCode: '2202', debitPaise: 0, creditPaise: order.sgstPaise, memo: 'Output SGST' });
    }
    if (order.serviceChargePaise > 0) {
      lines.push({ accountCode: '4004', debitPaise: 0, creditPaise: order.serviceChargePaise, memo: 'Service charge' });
    }
    const dr = lines.reduce((s, l) => s + l.debitPaise, 0);
    const cr = lines.reduce((s, l) => s + l.creditPaise, 0);
    if (dr !== cr) {
      const diff = dr - cr;
      if (diff > 0) lines.push({ accountCode: '4001', debitPaise: 0, creditPaise: diff, memo: 'Round-off' });
      else lines.push({ accountCode: '4090', debitPaise: Math.abs(diff), creditPaise: 0, memo: 'Round-off' });
    }
    return this.accountingService.postJournal(actor, {
      outletId: order.outletId,
      idempotencyKey: `pos-sale:${order.id}`,
      sourceType: 'pos_sale',
      sourceId: order.id,
      description: `POS Sale ${order.orderNumber}`,
      lines,
    });
  }

  /**
   * Idempotent webhook handler with HMAC signature verification.
   */
  async handleWebhook(
    rawBody: string,
    signature: string,
    payload: {
      tenantId: string;
      providerRef: string;
      eventId: string;
      status: 'captured' | 'failed';
    },
  ) {
    const secret = process.env.PAYMENT_WEBHOOK_SECRET;
    if (!secret || !secret.trim()) {
      throw new ServiceUnavailableException('Payment webhook secret is not configured');
    }
    if (!this.provider.verifyWebhookSignature(rawBody, signature, secret)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    const payment = await this.paymentRepo.findOne({
      where: { tenantId: payload.tenantId, providerRef: payload.providerRef },
    });
    if (!payment) {
      throw new NotFoundException('Payment reference not found');
    }

    await this.assertManualPaymentAllowed(payment.tenantId, payment.orderId);

    // Idempotent: if already captured, return without double-counting
    if (payment.status === 'captured') {
      return { ok: true, deduplicated: true, paymentId: payment.id };
    }

    payment.status = payload.status;
    payment.metadata = { ...(payment.metadata || {}), webhookEventId: payload.eventId };
    await this.paymentRepo.save(payment);

    if (payload.status === 'captured') {
      const order = await this.orderRepo.findOne({
        where: { id: payment.orderId, tenantId: payment.tenantId },
      });
      if (order) {
        await this.applyCapturedAmount(order, payment.amountPaise);
      }
    }

    return { ok: true, deduplicated: false, paymentId: payment.id };
  }

  async refundPayment(actor: AuthenticatedUser, paymentId: string, amountPaise?: number) {
    const payment = await this.paymentRepo.findOne({
      where: { id: paymentId, tenantId: actor.tenantId },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    if (['razorpay', 'razorpay_test', 'razorpay_live'].includes(payment.provider)) {
      throw new ServiceUnavailableException('Razorpay refunds require verification with the restaurant payment account');
    }
    if (payment.status !== 'captured') {
      throw new BadRequestException('Only captured payments can be refunded');
    }

    const refundAmt = amountPaise ?? payment.amountPaise - payment.refundedPaise;
    assertPaise(refundAmt, 'refundAmountPaise');
    if (refundAmt <= 0 || payment.refundedPaise + refundAmt > payment.amountPaise) {
      throw new BadRequestException('Invalid refund amount');
    }

    if (payment.providerRef) {
      await this.provider.refund(payment.providerRef, refundAmt);
    }

    payment.refundedPaise += refundAmt;
    if (payment.refundedPaise >= payment.amountPaise) {
      payment.status = 'refunded';
    }
    await this.paymentRepo.save(payment);

    const order = await this.orderRepo.findOne({
      where: { id: payment.orderId, tenantId: actor.tenantId },
    });
    if (order) {
      order.paidPaise = Math.max(0, order.paidPaise - refundAmt);
      await this.orderRepo.save(order);
    }

    await this.auditLogService.record({
      tenantId: actor.tenantId,
      outletId: actor.outletId,
      userId: actor.userId,
      action: 'payment.refunded',
      resource: 'payment',
      resourceId: payment.id,
      metadata: { refundPaise: refundAmt },
    });

    return payment;
  }

  async listOrderPayments(tenantId: string, orderId: string) {
    return this.paymentRepo.find({
      where: { tenantId, orderId },
      order: { createdAt: 'ASC' },
    });
  }

  async getSettlementReport(tenantId: string, outletId: string, from?: string, to?: string) {
    const ranged = from !== undefined || to !== undefined;
    if (ranged && !(Date.parse(from ?? '') < Date.parse(to ?? ''))) {
      throw new BadRequestException('Invalid settlement date range');
    }
    const allPayments = await this.paymentRepo.find({
      select: ['paymentMode', 'provider', 'method', 'amountPaise', 'refundedPaise'],
      where: {
        tenantId, outletId, status: 'captured',
        ...(from && to && { createdAt: And(MoreThanOrEqual(new Date(from)), LessThan(new Date(to))) }),
      },
    });
    // Test Mode does not transfer money and must never inflate real collections.
    const payments = allPayments.filter((payment) => payment.paymentMode !== 'test' && payment.provider !== 'razorpay_test');

    const byMethod: Record<string, number> = {
      cash: 0,
      upi: 0,
      card: 0,
      wallet: 0,
    };

    const countByMethod = { ...byMethod };
    for (const p of payments) {
      countByMethod[p.method] = (countByMethod[p.method] ?? 0) + 1;
      byMethod[p.method] = (byMethod[p.method] ?? 0) + (p.amountPaise - p.refundedPaise);
    }

    const totalNetPaise = Object.values(byMethod).reduce((a, b) => a + b, 0);
    if (ranged) return { byMethod, countByMethod };
    return { outletId, count: payments.length, byMethod, totalNetPaise };
  }

  private async applyCapturedAmount(order: OrderEntity, amountPaise: number, cashierName?: string, manager?: EntityManager) {
    const tables = manager?.getRepository(TableEntity) ?? this.tableRepo;
    order.paidPaise += amountPaise;
    if (order.paidPaise >= order.totalPaise && order.totalPaise > 0) {
      order.status = 'settled';
      if (order.tableId) {
        await tables.update(
          { id: order.tableId, tenantId: order.tenantId, outletId: order.outletId, activeOrderId: order.id },
          { status: 'free', activeOrderId: null, mergedIntoTableId: null },
        );
        await tables.update(
          { mergedIntoTableId: order.tableId, tenantId: order.tenantId, outletId: order.outletId },
          { status: 'free', activeOrderId: null, mergedIntoTableId: null },
        );
      }
    }
    const saved = await (manager?.getRepository(OrderEntity) ?? this.orderRepo).save(order);
    if (!manager) this.notifyPayment(saved, cashierName);
    return saved;
  }

  private notifyPayment(saved: OrderEntity, cashierName?: string) {
    this.ordersGateway?.emitOrderSnapshot(saved.tenantId, saved.outletId, { order: orderView(saved), paymentOnly: true, settledByName: saved.status === 'settled' ? cashierName : undefined });
    if (saved.status === 'settled' && saved.tableId) {
      this.ordersGateway?.emitTableUpdated(saved.tenantId, saved.outletId, {
        table: { id: saved.tableId, status: 'free', activeOrderId: null },
      });
    }
  }
}
