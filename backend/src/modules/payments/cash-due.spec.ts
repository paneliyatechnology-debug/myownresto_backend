import { PaymentsService } from './payments.service';
import { OrderEntity } from '../orders/entities/order.entity';
import { PaymentEntity } from './entities/payment.entity';

describe('outstanding cash collection', () => {
  const actor = { tenantId: 'tenant', outletId: 'outlet', userId: 'cashier' } as any;
  const input = { orderId: 'order', amountPaise: 37800, tenderedPaise: 50000, idempotencyKey: 'cashdue:1234567890' };
  const make = () => {
    const order: any = { id: 'order', tenantId: 'tenant', outletId: 'outlet', totalPaise: 40000, paidPaise: 2200, roundOffPaise: 0, status: 'open', paymentMode: 'live', tableId: 'table' };
    let payment: any = null;
    const manager = {
      findOne: jest.fn(async (entity) => entity === OrderEntity ? order : entity === PaymentEntity ? payment : null),
      query: jest.fn().mockResolvedValue([]),
      create: jest.fn((_, data) => data),
      save: jest.fn(async (entity, value) => { if (entity === PaymentEntity) payment = { id: 'payment', ...value }; return entity === PaymentEntity ? payment : value; }),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const service = new PaymentsService({} as any, {} as any, {} as any, {} as any, { transaction: (fn: any) => fn(manager) } as any);
    return { service, manager, order };
  };
  it('never waives a newly added item as part of a previously approved shortfall', async () => {
    const { service, manager } = make();
    await expect(service.collectCashDue({ ...actor, permissions: ['give_discount'] }, {
      ...input, amountPaise: 30000, expectedDuePaise: 31000, waiveShortfall: true,
    })).rejects.toThrow('Bill changed');
    expect(manager.save).not.toHaveBeenCalled();
  });
  it('settles the remaining amount, gives change and deduplicates a retry', async () => {
    const { service, manager, order } = make();
    const first = await service.collectCashDue(actor, input);
    expect(first.payment.changePaise).toBe(12200);
    expect(order.status).toBe('settled');
    expect(order.paidPaise).toBe(40000);
    const retry = await service.collectCashDue(actor, input);
    expect(retry.deduplicated).toBe(true);
    expect(manager.update).toHaveBeenCalledTimes(1);
  });
  it('rejects insufficient cash and a stale balance', async () => {
    const { service, manager } = make();
    await expect(service.collectCashDue(actor, { ...input, tenderedPaise: 100 })).rejects.toThrow();
    await expect(service.collectCashDue(actor, { ...input, amountPaise: 10000 })).rejects.toThrow('Balance changed');
    expect(manager.save).not.toHaveBeenCalled();
  });
  it('records returned change once and prevents over-return', async () => {
    const payment: any = { id: 'pay', method: 'cash', changePaise: 12200, metadata: { cashDueCollection: true, changeReturnedPaise: 0, changeReturns: [] } };
    const manager = { findOne: jest.fn().mockResolvedValue(payment), create: jest.fn((_, value) => value), save: jest.fn(async (_, value) => value) };
    const service = new PaymentsService({} as any, {} as any, {} as any, {} as any, { transaction: (fn: any) => fn(manager) } as any);
    const key = 'change:1234567890123456';
    await service.recordCashChange(actor, 'pay', 5000, key);
    expect(payment.metadata.changeReturnedPaise).toBe(5000);
    expect((await service.recordCashChange(actor, 'pay', 5000, key)).deduplicated).toBe(true);
    await expect(service.recordCashChange(actor, 'pay', 8000, 'change:another123456789')).rejects.toThrow('exceeds');
    expect(payment.metadata.changeReturnedPaise).toBe(5000);
  });

  it('records partial cash payment while leaving remaining balance open', async () => {
    const { service, manager, order } = make();
    const res = await service.collectCashDue(actor, {
      orderId: 'order',
      amountPaise: 20000,
      tenderedPaise: 20000,
      allowPartial: true,
      idempotencyKey: 'cashdue:partial12345678',
    });
    expect(res.payment.amountPaise).toBe(20000);
    expect(res.payment.metadata?.partial).toBe(true);
    expect(order.paidPaise).toBe(22200);
    expect(order.status).toBe('open');
    expect(manager.update).not.toHaveBeenCalled();
  });

  it('waives shortfall as round-off and settles when permitted', async () => {
    const { service, manager, order } = make();
    const permActor = { ...actor, permissions: ['give_discount'] };
    const res = await service.collectCashDue(permActor, {
      orderId: 'order',
      amountPaise: 37000,
      tenderedPaise: 37000,
      waiveShortfall: true,
      idempotencyKey: 'cashdue:waive1234567890',
    });
    expect(res.payment.amountPaise).toBe(37000);
    expect(res.payment.metadata?.waivedPaise).toBe(800);
    expect(order.totalPaise).toBe(39200);
    expect(order.roundOffPaise).toBe(-800);
    expect(order.paidPaise).toBe(39200);
    expect(order.status).toBe('settled');
    expect(manager.update).toHaveBeenCalledTimes(1);

    await expect(
      service.collectCashDue(actor, {
        orderId: 'order',
        amountPaise: 37000,
        tenderedPaise: 37000,
        waiveShortfall: true,
        idempotencyKey: 'cashdue:waive-unauth1234',
      }),
    ).rejects.toThrow('give_discount');
  });

  it('tracks POS capture change and lets cashier mark pending change returned', async () => {
    const savedPayments: any[] = [];
    const order: any = {
      id: 'pos-order',
      tenantId: 'tenant',
      outletId: 'outlet',
      totalPaise: 18900,
      paidPaise: 0,
      status: 'open',
      tableId: null,
    };
    const paymentRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      find: jest.fn(async () => savedPayments),
      create: jest.fn((data) => data),
      save: jest.fn(async (val) => {
        const rec = { id: 'pay-pos-1', createdAt: new Date(), ...val };
        savedPayments.push(rec);
        return rec;
      }),
    };
    const orderRepo = {
      findOne: jest.fn().mockResolvedValue(order),
      save: jest.fn(async (val) => val),
    };
    const manager = {
      getRepository: (entity: unknown) => entity === OrderEntity ? orderRepo : paymentRepo,
      query: async () => [],
      findOne: jest.fn(async () => savedPayments[0]),
      create: jest.fn((_, val) => val),
      save: jest.fn(async (_, val) => val),
    };
    const dataSource = {
      query: jest.fn().mockResolvedValue([]),
      transaction: (fn: any) => fn(manager),
    };
    const auditLogService = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new PaymentsService(
      paymentRepo as any,
      orderRepo as any,
      {} as any,
      auditLogService as any,
      dataSource as any,
    );

    const cap = await service.capturePayment(actor, {
      orderId: 'pos-order',
      method: 'cash',
      amountPaise: 18900,
      tenderedPaise: 20000,
      changeAction: 'pending',
      idempotencyKey: 'pos-change-123456789012',
    });
    expect(cap.payment.changePaise).toBe(1100);
    expect(cap.payment.metadata?.changeReturnedPaise).toBe(0);

    const history = await service.cashChangeHistory(actor, 'pos-order');
    expect(history).toHaveLength(1);
    expect(history[0].changePaise).toBe(1100);
    expect(history[0].returnedPaise).toBe(0);

    await service.recordCashChange(actor, 'pay-pos-1', 1100, 'change-return-12345678');
    expect(savedPayments[0].metadata.changeReturnedPaise).toBe(1100);
  });
});
