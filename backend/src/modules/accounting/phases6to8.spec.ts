import { BadRequestException } from '@nestjs/common';
import { AccountingService } from './accounting.module';
import { MultiOutletService } from '../multi-outlet/multi-outlet.module';
import { OnlineOrderingService } from '../online-ordering/online-ordering.module';
import { PaymentsService } from '../payments/payments.service';

describe('Phases 6-8 Backend Services', () => {
  const actor = {
    userId: 'user-1',
    tenantId: 'tenant-1',
    outletId: 'outlet-1',
    roleId: 'role-1',
    roleName: 'owner',
    permissions: ['*'],
  };

  it('rejects unbalanced accounting journal entries', async () => {
    const accRepo = {
      find: jest.fn().mockResolvedValue([{ id: 'a1', code: '1002', name: 'Cash', category: 'asset' }]),
    } as any;
    const periodRepo = {
      find: jest.fn().mockResolvedValue([{ id: 'p1', status: 'open', startDate: '2026-04-01', endDate: '2027-03-31' }]),
      findOne: jest.fn().mockResolvedValue(null),
    } as any;
    const journalRepo = {
      findOne: jest.fn().mockResolvedValue(null),
    } as any;
    const svc = new AccountingService(
      {} as any,
      accRepo,
      periodRepo,
      journalRepo,
      {} as any,
      {} as any,
    );

    jest.spyOn(svc, "ensureDefaults").mockResolvedValue(await accRepo.find());
    await expect(
      svc.postJournal(actor, {
        idempotencyKey: 'k1',
        sourceType: 'manual',
        description: 'Unbalanced',
        lines: [
          { accountCode: '1002', debitPaise: 500, creditPaise: 0 },
          { accountCode: '4001', debitPaise: 0, creditPaise: 400 },
        ],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('prevents same-outlet stock transfer in MultiOutletService', async () => {
    const svc = new MultiOutletService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(
      svc.createTransfer(actor, {
        sourceOutletId: 'outlet-1',
        destinationOutletId: 'outlet-1',
        lines: [{ ingredientId: 'ing-1', ingredientName: 'Milk', unit: 'ml', requestedQty: 500 }],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects inactive QR token and missing tracking token in OnlineOrderingService', async () => {
    const qrRepo = {
      findOne: jest.fn().mockResolvedValue({ id: 'qr1', qrToken: 'qr_bad', status: 'inactive' }),
    } as any;
    const onlineOrderRepo = {
      findOne: jest.fn().mockResolvedValue(null),
    } as any;

    const svc = new OnlineOrderingService(
      {} as any,
      {} as any,
      qrRepo,
      {} as any,
      onlineOrderRepo,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(svc.resolvePublicQr('qr_bad')).rejects.toThrow('inactive');
    await expect(svc.trackPublicOrder('ord-1', '')).rejects.toThrow('Tracking token is required');
  });

  it('rejects double settlement and insufficient split total in PaymentsService.settleOrderSplits', async () => {
    const orderRepo = {
      findOne: jest
        .fn()
        .mockResolvedValueOnce({ id: 'o1', tenantId: 'tenant-1', status: 'settled', totalPaise: 10000, paidPaise: 10000 })
        .mockResolvedValueOnce({ id: 'o2', tenantId: 'tenant-1', status: 'open', totalPaise: 10000, paidPaise: 0 }),
    } as any;
    const paySvc = new PaymentsService(
      {} as any,
      orderRepo,
      {} as any,
      { record: jest.fn() } as any,
      { transaction: (fn: any) => fn({
        getRepository: (entity: any) => entity.name === 'OrderEntity' ? orderRepo : { findOne: async () => null },
      }) } as any,
    );

    await expect(
      paySvc.settleOrderSplits(actor, {
        orderId: 'o1',
        splits: [{ method: 'cash', amountPaise: 10000 }],
      }),
    ).rejects.toThrow('already settled');

    await expect(
      paySvc.settleOrderSplits(actor, {
        orderId: 'o2',
        splits: [
          { method: 'cash', amountPaise: 4000 },
          { method: 'upi', amountPaise: 4000 },
        ],
      }),
    ).rejects.toThrow('less than remaining due');
  });
});
