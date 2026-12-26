import { OrderEntity } from '../orders/entities/order.entity';
import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import * as crypto from 'crypto';
import { PermissionKey, RoleName } from '../auth/constants/permissions.constant';
import { AuditLogService } from '../auth/services/audit-log.service';
import { PaymentsService } from './payments.service';

const mockRepo = () => ({
  findOne: jest.fn(),
  find: jest.fn().mockResolvedValue([]),
  create: jest.fn((v) => v),
  save: jest.fn(async (v) => ({ id: 'pay-1', ...v })),
  update: jest.fn().mockResolvedValue({}),
});

describe('PaymentsService (UPI QR, webhook idempotency, cash change)', () => {
  let service: PaymentsService;
  let paymentRepo: ReturnType<typeof mockRepo>;
  let orderRepo: ReturnType<typeof mockRepo>;

  const connection = (rows: unknown[]) => ({
    transaction: (fn: any) => fn({
      query: async () => rows,
      getRepository: (entity: unknown) => entity === OrderEntity ? orderRepo : paymentRepo,
      create: (_: unknown, data: unknown) => data,
      save: jest.fn(),
    }),
    query: async () => rows,
  });

  beforeEach(() => {
    paymentRepo = mockRepo();
    orderRepo = mockRepo();
    service = new PaymentsService(
      paymentRepo as any,
      orderRepo as any,
      mockRepo() as any,
      { record: jest.fn().mockResolvedValue({}) } as unknown as AuditLogService,
      connection([]) as any,
    );
  });

  it('keeps the display read-only and rejects malformed pairing keys', async () => {
    const query = jest.fn().mockResolvedValue([]);
    Object.assign(paymentRepo, { query });
    await expect(service.customerDisplay('')).rejects.toThrow('Invalid display key');
    expect(query).not.toHaveBeenCalled();
    const key = 'a'.repeat(64);
    await service.customerDisplay(key);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("p.status='pending'"),
      [crypto.createHash('sha256').update(key).digest('hex')]);
    await expect(service.finishDirect({roleName:'cashier', outletId:'x'} as any,'id',key)).rejects.toThrow('owner');
    expect(paymentRepo.findOne).not.toHaveBeenCalled();
  });

  it('refuses Done from a different register even with the same owner', async () => {
    const manager = { findOne:jest.fn().mockResolvedValueOnce({id:'ord'})
      .mockResolvedValueOnce({status:'pending', metadata:{userId:'owner',originHash:'other'}}), save:jest.fn() };
    paymentRepo.findOne.mockResolvedValue({orderId:'ord'});
    const db = {transaction: (fn: any) => fn(manager)};
    const pos = new PaymentsService(paymentRepo as any,orderRepo as any,mockRepo() as any,{} as any,db as any);
    await expect(pos.finishDirect({roleName:'owner',userId:'owner',outletId:'x'} as any,
      'id','b'.repeat(64))).rejects.toThrow('original register');
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('rejects manual capture for gateway orders awaiting verification', async () => {
    orderRepo.findOne.mockResolvedValue({ id: 'ord-1', tenantId: 't-1', status: 'open', totalPaise: 10000, paidPaise: 0 });
    const guarded = new PaymentsService(paymentRepo as any, orderRepo as any, mockRepo() as any, { record: jest.fn() } as any, connection([{ id: 'online-1' }]) as any);
    await expect(guarded.capturePayment({ tenantId: 't-1' } as any, { orderId: 'ord-1', method: 'cash', amountPaise: 10000 })).rejects.toThrow('verified gateway payment');
    expect(paymentRepo.save).not.toHaveBeenCalled();
  });

  it('excludes Razorpay test payments from the real settlement report', async () => {
    paymentRepo.find.mockResolvedValue([
      { provider: 'razorpay_test', method: 'upi', amountPaise: 145500, refundedPaise: 0 },
      { provider: 'other', paymentMode: 'test', method: 'card', amountPaise: 25000, refundedPaise: 0 },
      { provider: 'manual', method: 'cash', amountPaise: 50000, refundedPaise: 0 },
    ]);
    const report = await service.getSettlementReport('t-1', 'outlet-1');
    expect(report.totalNetPaise).toBe(50000);
    expect(report.byMethod.upi).toBe(0);
    expect(report.count).toBe(1);
  });

  it('does not report an unverified Razorpay gateway refund as successful', async () => {
    paymentRepo.findOne.mockResolvedValue({ id: 'p-1', tenantId: 't-1', orderId: 'o-1', provider: 'razorpay_test', status: 'captured', amountPaise: 100, refundedPaise: 0, providerRef: 'pay_test' });
    await expect(service.refundPayment({ tenantId: 't-1' } as any, 'p-1')).rejects.toThrow('Razorpay refunds require verification');
    expect(paymentRepo.save).not.toHaveBeenCalled();
    expect(orderRepo.save).not.toHaveBeenCalled();
  });

  it('rejects webhook when PAYMENT_WEBHOOK_SECRET is missing (no dev fallback)', async () => {
    const prev = process.env.PAYMENT_WEBHOOK_SECRET;
    delete process.env.PAYMENT_WEBHOOK_SECRET;
    const rawBody = '{"test":1}';
    const devSig = crypto.createHmac('sha256', 'rasoios-webhook-secret').update(rawBody).digest('hex');
    try {
      await expect(
        service.handleWebhook(rawBody, devSig, {
          tenantId: 't-1',
          providerRef: 'qr_1',
          eventId: 'evt_1',
          status: 'captured',
        }),
      ).rejects.toThrow(ServiceUnavailableException);
    } finally {
      if (prev !== undefined) process.env.PAYMENT_WEBHOOK_SECRET = prev;
    }
  });

  it('rejects webhook with invalid HMAC signature', async () => {
    const prev = process.env.PAYMENT_WEBHOOK_SECRET;
    process.env.PAYMENT_WEBHOOK_SECRET = 'test-webhook-secret-123';
    try {
      await expect(
        service.handleWebhook('{"test":1}', 'bad-sig', {
          tenantId: 't-1',
          providerRef: 'qr_1',
          eventId: 'evt_1',
          status: 'captured',
        }),
      ).rejects.toThrow(UnauthorizedException);
    } finally {
      if (prev === undefined) delete process.env.PAYMENT_WEBHOOK_SECRET;
      else process.env.PAYMENT_WEBHOOK_SECRET = prev;
    }
  });

  it('handles duplicate webhooks idempotently without double-crediting order', async () => {
    const prev = process.env.PAYMENT_WEBHOOK_SECRET;
    process.env.PAYMENT_WEBHOOK_SECRET = 'test-webhook-secret-123';
    const payload = {
      tenantId: 't-1',
      providerRef: 'qr_1',
      eventId: 'evt_1',
      status: 'captured' as const,
    };
    const rawBody = JSON.stringify(payload);
    const sig = crypto.createHmac('sha256', process.env.PAYMENT_WEBHOOK_SECRET).update(rawBody).digest('hex');

    paymentRepo.findOne.mockResolvedValue({
      id: 'pay-1',
      tenantId: 't-1',
      orderId: 'ord-1',
      amountPaise: 50000,
      status: 'captured',
    });

    try {
      const res = await service.handleWebhook(rawBody, sig, payload);
      expect(res).toEqual({ ok: true, deduplicated: true, paymentId: 'pay-1' });
      expect(orderRepo.save).not.toHaveBeenCalled();
    } finally {
      if (prev === undefined) delete process.env.PAYMENT_WEBHOOK_SECRET;
      else process.env.PAYMENT_WEBHOOK_SECRET = prev;
    }
  });

  it('rejects an outdated checkout even when the replacement items cost the same', async () => {
    orderRepo.findOne.mockResolvedValue({ id: 'bill', status: 'kot_sent', version: 4, totalPaise: 31500, paidPaise: 0 });
    await expect(service.settleOrderSplits({ tenantId: 't', outletId: 'o' } as any, {
      orderId: 'bill', expectedVersion: 3, splits: [{ method: 'cash', amountPaise: 31500 }],
    })).rejects.toThrow('Bill changed');
    expect(paymentRepo.save).not.toHaveBeenCalled();
  });

  it('locks each bill, permits exact retries and rejects competing cashier keys', async () => {
    const actor = { tenantId: 't', outletId: 'out' } as any;
    const input = { orderId: 'bill', method: 'cash' as const, amountPaise: 31500, idempotencyKey: 'first' };
    orderRepo.findOne.mockResolvedValue({ id: 'bill', status: 'billed', totalPaise: 31500, paidPaise: 0 });
    const first = await service.capturePayment(actor, input);
    expect(orderRepo.findOne).toHaveBeenCalledWith({
      where: { tenantId: 't', outletId: 'out', id: 'bill' }, lock: { mode: 'pessimistic_write' },
    });
    paymentRepo.findOne.mockResolvedValueOnce(first.payment);
    expect((await service.capturePayment(actor, input)).deduplicated).toBe(true);
    await expect(service.capturePayment(actor, { ...input, idempotencyKey: 'second' })).rejects.toThrow('already settled');
    expect(paymentRepo.save).toHaveBeenCalledTimes(1);
  });

  it('calculates cash change accurately and settles order', async () => {
    orderRepo.findOne.mockResolvedValue({
      id: 'ord-1',
      tenantId: 't-1',
      totalPaise: 35000,
      paidPaise: 0,
      status: 'billed',
      tableId: null,
    });
    paymentRepo.findOne.mockResolvedValue(null);

    const res = await service.capturePayment(
      {
        userId: 'u-1',
        tenantId: 't-1',
        outletId: 'o-1',
        roleId: 'r-1',
        roleName: RoleName.CASHIER,
        permissions: [PermissionKey.SETTLE_BILL],
      },
      {
        orderId: 'ord-1',
        method: 'cash',
        amountPaise: 35000,
        tenderedPaise: 50000,
      },
    );

    expect(res.payment.changePaise).toBe(15000);
    expect(res.order.status).toBe('settled');
  });

  it('processes partial and full refunds, decrements order.paidPaise, and rejects over-refunds', async () => {
    const payment = {
      id: 'pay-1',
      tenantId: 't-1',
      orderId: 'ord-1',
      amountPaise: 50000,
      refundedPaise: 0,
      status: 'captured',
      providerRef: null,
    };
    const order = { id: 'ord-1', tenantId: 't-1', paidPaise: 50000 };
    paymentRepo.findOne.mockResolvedValue(payment);
    orderRepo.findOne.mockResolvedValue(order);

    const actor = {
      userId: 'u-1',
      tenantId: 't-1',
      outletId: 'o-1',
      roleId: 'r-1',
      roleName: RoleName.MANAGER,
      permissions: [PermissionKey.REFUND],
    };

    const r1 = await service.refundPayment(actor, 'pay-1', 20000);
    expect(r1.refundedPaise).toBe(20000);
    expect(r1.status).toBe('captured');
    expect(order.paidPaise).toBe(30000);

    await expect(service.refundPayment(actor, 'pay-1', 40000)).rejects.toThrow(/Invalid refund/i);

    const r2 = await service.refundPayment(actor, 'pay-1', 30000);
    expect(r2.refundedPaise).toBe(50000);
    expect(r2.status).toBe('refunded');
    expect(order.paidPaise).toBe(0);
  });
});
