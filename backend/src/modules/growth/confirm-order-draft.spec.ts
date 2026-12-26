import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { answerQuestion } from './resto-ai';
import { confirmOrderDraft } from './confirm-order-draft';

const ITEM_1 = '11111111-1111-4111-8111-111111111111';
const ITEM_2 = '22222222-2222-4222-8222-222222222222';
const TABLE_1 = '33333333-3333-4333-8333-333333333333';
const ORDER_1 = '44444444-4444-4444-8444-444444444444';
const KOT_1 = '55555555-5555-4555-8555-555555555555';

const actor: any = {
  userId: 'u-1',
  tenantId: 't-1',
  outletId: 'o-1',
  name: 'Owner',
  roleName: 'owner',
  features: ['ai', 'pos', 'reports', 'tables', 'kds'],
  permissions: ['view_reports', 'create_order'],
};

function makeDeps() {
  const orderRepo = { query: jest.fn() };
  const aiLogRepo = {
    create: jest.fn((v) => v),
    save: jest.fn(async (v) => ({ id: 'log-1', ...v })),
    update: jest.fn(async () => ({})),
  };
  const ordersService = {
    createOrSyncOrder: jest.fn(),
    openOrJoinTableOrder: jest.fn(),
    sendKot: jest.fn(),
  };
  return { orderRepo, aiLogRepo, ordersService };
}

describe('AI order draft & confirm', () => {
  it('returns structured orderDraft with merged duplicate lines', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([
        {
          id: ITEM_1,
          name: 'Dosa',
          base_price_paise: 10000,
          discounted_price_paise: null,
          gst_rate: 5,
          gst_mode: 'exclusive',
          is_available: true,
          dine_in_available: true,
        },
        {
          id: ITEM_2,
          name: 'Tea',
          base_price_paise: 2000,
          discounted_price_paise: null,
          gst_rate: 5,
          gst_mode: 'inclusive',
          is_available: true,
          dine_in_available: true,
        },
      ])
      .mockResolvedValueOnce([{ name: 'Main Outlet' }]);

    const res = await answerQuestion({ query } as any, actor, 'Order 1 Dosa, 1 Tea, 1 Dosa');
    expect(res.intent).toBe('order');
    expect((res as any).draft).toBe(true);
    expect((res as any).orderDraft).toEqual({
      outletId: 'o-1',
      items: [
        { itemId: ITEM_1, name: 'Dosa', quantity: 2, unitPricePaise: 10000, gstRate: 5, gstMode: 'exclusive' },
        { itemId: ITEM_2, name: 'Tea', quantity: 1, unitPricePaise: 2000, gstRate: 5, gstMode: 'inclusive' },
      ],
      estimatedTotalPaise: 23000,
    });
  });

  it('flags items unavailable for dine-in when drafting', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([
        {
          id: ITEM_1,
          name: 'Parcel Box',
          base_price_paise: 10000,
          is_available: true,
          dine_in_available: false,
          gst_rate: 5,
          gst_mode: 'exclusive',
        },
      ])
      .mockResolvedValueOnce([{ name: 'Dosa' }]);

    const res = await answerQuestion({ query } as any, actor, 'Order 1 Parcel Box');
    expect(res.answer).toContain('unavailable for dine-in');
    expect((res as any).orderDraft).toBeUndefined();
  });

  it('creates a new dine-in order on a free table and sends KOT immediately', async () => {
    const deps = makeDeps();
    deps.orderRepo.query
      .mockResolvedValueOnce([]) // existing orders by clientOrderId
      .mockResolvedValueOnce([]) // existing ai_logs
      .mockResolvedValueOnce([{ id: ITEM_1, name: 'Dosa', is_available: true, dine_in_available: true }])
      .mockResolvedValueOnce([
        { id: TABLE_1, code: 'T3', name: 'Table 3', status: 'free', active_order_id: null, merged_into_table_id: null },
      ])
      .mockResolvedValueOnce([]); // fallback active order check

    deps.ordersService.createOrSyncOrder.mockResolvedValue({
      order: { id: ORDER_1, orderNumber: 'ORD-101', status: 'open', totalPaise: 21000, tableId: TABLE_1 },
    });
    deps.ordersService.sendKot.mockResolvedValue({
      order: { id: ORDER_1, orderNumber: 'ORD-101', status: 'kot_sent', totalPaise: 21000, tableId: TABLE_1 },
      kots: [{ id: KOT_1, kotNumber: 'KOT-101-MAI', kitchenStation: 'main', status: 'preparing' }],
    });

    const res = await confirmOrderDraft(deps as any, actor, {
      clientOrderId: 'draft-12345678',
      outletId: 'o-1',
      tableId: TABLE_1,
      expectedOrderId: null,
      items: [{ itemId: ITEM_1, quantity: 2 }],
    });

    expect(deps.ordersService.createOrSyncOrder).toHaveBeenCalledWith(
      actor,
      {
        clientOrderId: 'ai:draft-12345678',
        orderType: 'dine_in',
        tableId: TABLE_1,
        items: [{ itemId: ITEM_1, quantity: 2 }],
      },
      'live',
    );
    expect(deps.ordersService.sendKot).toHaveBeenCalledWith(actor, ORDER_1);
    expect(res.mode).toBe('created');
    expect(res.deduplicated).toBe(false);
    expect(res.order.orderNumber).toBe('ORD-101');
    expect(res.table.code).toBe('T3');
    expect(res.kots[0].kotNumber).toBe('KOT-101-MAI');
    expect(deps.aiLogRepo.save).toHaveBeenCalledTimes(1);
  });

  it('appends to a running table and sends KOT delta when expectedOrderId matches', async () => {
    const deps = makeDeps();
    deps.orderRepo.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: ITEM_1, name: 'Dosa', is_available: true, dine_in_available: true }])
      .mockResolvedValueOnce([
        { id: TABLE_1, code: 'T5', name: 'Table 5', status: 'running', active_order_id: ORDER_1, merged_into_table_id: null },
      ])
      .mockResolvedValueOnce([
        { id: ORDER_1, order_number: 'ORD-55', status: 'kot_sent', total_paise: 10000, table_id: TABLE_1 },
      ]);

    deps.ordersService.openOrJoinTableOrder.mockResolvedValue({
      order: { id: ORDER_1, orderNumber: 'ORD-55', status: 'kot_sent', totalPaise: 31000, tableId: TABLE_1 },
    });
    deps.ordersService.sendKot.mockResolvedValue({
      order: { id: ORDER_1, orderNumber: 'ORD-55', status: 'kot_sent', totalPaise: 31000, tableId: TABLE_1 },
      kots: [{ id: KOT_1, kotNumber: 'KOT-56-MAI', kitchenStation: 'main', status: 'preparing' }],
    });

    const res = await confirmOrderDraft(deps as any, actor, {
      clientOrderId: 'append-12345678',
      outletId: 'o-1',
      tableId: TABLE_1,
      expectedOrderId: ORDER_1,
      items: [{ itemId: ITEM_1, quantity: 1 }],
    });

    expect(deps.ordersService.openOrJoinTableOrder).toHaveBeenCalledWith(actor, TABLE_1, {
      items: [{ itemId: ITEM_1, quantity: 1 }],
    });
    expect(deps.ordersService.sendKot).toHaveBeenCalledWith(actor, ORDER_1);
    expect(res.mode).toBe('appended');
    expect(deps.aiLogRepo.save).toHaveBeenCalledTimes(1);
    expect(deps.aiLogRepo.update).toHaveBeenCalledTimes(1);
  });

  it('recovers missing KOT without duplicating items on append retry', async () => {
    const deps = makeDeps();
    deps.orderRepo.query
      .mockResolvedValueOnce([]) // no order by ai:clientOrderId
      .mockResolvedValueOnce([
        { id: 'log-1', response: JSON.stringify({ orderId: ORDER_1, mode: 'appended', kotIds: [] }) },
      ])
      .mockResolvedValueOnce([
        { id: ORDER_1, order_number: 'ORD-55', status: 'kot_sent', total_paise: 31000, table_id: TABLE_1 },
      ])
      .mockResolvedValueOnce([{ id: TABLE_1, code: 'T5', name: 'Table 5', status: 'running' }]);

    deps.ordersService.sendKot.mockResolvedValue({
      order: { id: ORDER_1, orderNumber: 'ORD-55', status: 'kot_sent', totalPaise: 31000, tableId: TABLE_1 },
      kots: [{ id: KOT_1, kotNumber: 'KOT-56-MAI', kitchenStation: 'main', status: 'preparing' }],
    });

    const res = await confirmOrderDraft(deps as any, actor, {
      clientOrderId: 'append-retry-01',
      outletId: 'o-1',
      tableId: TABLE_1,
      expectedOrderId: ORDER_1,
      items: [{ itemId: ITEM_1, quantity: 1 }],
    });

    expect(deps.ordersService.openOrJoinTableOrder).not.toHaveBeenCalled();
    expect(deps.ordersService.sendKot).toHaveBeenCalledWith(actor, ORDER_1);
    expect(res.deduplicated).toBe(true);
    expect(res.kots[0].kotNumber).toBe('KOT-56-MAI');
  });

  it('retries sendKot on an existing open created order without creating another order', async () => {
    const deps = makeDeps();
    deps.orderRepo.query
      .mockResolvedValueOnce([
        { id: ORDER_1, order_number: 'ORD-77', status: 'open', total_paise: 21000, table_id: TABLE_1 },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: TABLE_1, code: 'T2', name: 'Table 2', status: 'running' }]);

    deps.ordersService.sendKot.mockResolvedValue({
      order: { id: ORDER_1, orderNumber: 'ORD-77', status: 'kot_sent', totalPaise: 21000, tableId: TABLE_1 },
      kots: [{ id: KOT_1, kotNumber: 'KOT-77-MAI', kitchenStation: 'main', status: 'preparing' }],
    });

    const res = await confirmOrderDraft(deps as any, actor, {
      clientOrderId: 'retry-open-0001',
      outletId: 'o-1',
      tableId: TABLE_1,
      items: [{ itemId: ITEM_1, quantity: 2 }],
    });

    expect(deps.ordersService.createOrSyncOrder).not.toHaveBeenCalled();
    expect(deps.ordersService.sendKot).toHaveBeenCalledWith(actor, ORDER_1);
    expect(res.deduplicated).toBe(true);
  });

  it('rejects free-table confirm if table became occupied', async () => {
    const deps = makeDeps();
    deps.orderRepo.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: ITEM_1, name: 'Dosa', is_available: true, dine_in_available: true }])
      .mockResolvedValueOnce([
        { id: TABLE_1, code: 'T3', name: 'Table 3', status: 'running', active_order_id: ORDER_1, merged_into_table_id: null },
      ])
      .mockResolvedValueOnce([
        { id: ORDER_1, order_number: 'ORD-99', status: 'kot_sent', total_paise: 10000, table_id: TABLE_1 },
      ]);

    await expect(
      confirmOrderDraft(deps as any, actor, {
        clientOrderId: 'occupied-123456',
        tableId: TABLE_1,
        expectedOrderId: null,
        items: [{ itemId: ITEM_1, quantity: 1 }],
      }),
    ).rejects.toThrow(ConflictException);
    expect(deps.ordersService.createOrSyncOrder).not.toHaveBeenCalled();
  });

  it('rejects billed, merged, missing tables and invalid inputs/permissions', async () => {
    const deps = makeDeps();

    await expect(
      confirmOrderDraft(deps as any, { ...actor, permissions: ['view_reports'] }, {
        clientOrderId: 'perm-12345678',
        tableId: TABLE_1,
        items: [{ itemId: ITEM_1, quantity: 1 }],
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      confirmOrderDraft(deps as any, actor, {
        clientOrderId: 'outlet-12345678',
        outletId: 'other-outlet',
        tableId: TABLE_1,
        items: [{ itemId: ITEM_1, quantity: 1 }],
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      confirmOrderDraft(deps as any, actor, {
        clientOrderId: 'qty-12345678',
        tableId: TABLE_1,
        items: [{ itemId: ITEM_1, quantity: 0 }],
      }),
    ).rejects.toThrow(BadRequestException);

    deps.orderRepo.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: ITEM_1, name: 'Dosa', is_available: true, dine_in_available: true }])
      .mockResolvedValueOnce([]);
    await expect(
      confirmOrderDraft(deps as any, actor, {
        clientOrderId: 'missing-12345678',
        tableId: TABLE_1,
        items: [{ itemId: ITEM_1, quantity: 1 }],
      }),
    ).rejects.toThrow(NotFoundException);

    deps.orderRepo.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: ITEM_1, name: 'Dosa', is_available: true, dine_in_available: true }])
      .mockResolvedValueOnce([
        { id: TABLE_1, code: 'T1', name: 'T1', status: 'free', active_order_id: null, merged_into_table_id: 'other' },
      ]);
    await expect(
      confirmOrderDraft(deps as any, actor, {
        clientOrderId: 'merged-12345678',
        tableId: TABLE_1,
        items: [{ itemId: ITEM_1, quantity: 1 }],
      }),
    ).rejects.toThrow(BadRequestException);

    deps.orderRepo.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: ITEM_1, name: 'Dosa', is_available: true, dine_in_available: true }])
      .mockResolvedValueOnce([
        { id: TABLE_1, code: 'T1', name: 'T1', status: 'billed', active_order_id: ORDER_1, merged_into_table_id: null },
      ]);
    await expect(
      confirmOrderDraft(deps as any, actor, {
        clientOrderId: 'billed-12345678',
        tableId: TABLE_1,
        expectedOrderId: ORDER_1,
        items: [{ itemId: ITEM_1, quantity: 1 }],
      }),
    ).rejects.toThrow(ConflictException);
  });
});
