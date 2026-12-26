import { BadRequestException } from '@nestjs/common';
import { PermissionKey, RoleName } from '../auth/constants/permissions.constant';
import { AuthenticatedUser } from '../auth/decorators/auth.decorators';
import { OrderItemEntity } from './entities/order-item.entity';
import { OrderEntity } from './entities/order.entity';
import { TableEntity } from './entities/table.entity';
import { OrdersService } from './orders.service';

const actor: AuthenticatedUser = {
  userId: 'u-1',
  tenantId: 't-1',
  outletId: 'o-1',
  roleId: 'r-1',
  roleName: RoleName.MANAGER,
  permissions: [PermissionKey.CREATE_ORDER, PermissionKey.SETTLE_BILL],
};

describe('OrdersService (Split, Merge, Transfer & KOT consistency)', () => {
  let service: OrdersService;
  let manager: {
    findOne: jest.Mock;
    query: jest.Mock;
    find: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
  };
  let orderRepo: { findOne: jest.Mock };
  let orderItemRepo: { find: jest.Mock };

  beforeEach(() => {
    manager = {
      query: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((_, v) => v),
      save: jest.fn(async (first, second) => (second !== undefined ? second : first)),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    orderRepo = { findOne: jest.fn() };
    orderItemRepo = { find: jest.fn().mockResolvedValue([]) };
    const dataSource = {
      transaction: jest.fn(async (cb: (m: typeof manager) => Promise<unknown>) => cb(manager)),
    };

    service = new OrdersService(
      dataSource as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      orderRepo as any,
      orderItemRepo as any,
      {} as any,
    );
  });

  it('replays a sync committed while waiting for the same table lock', async () => {
    const order = { id: 'ord', clientOrderId: 'device-1' };
    orderRepo.findOne.mockResolvedValue(null);
    manager.findOne.mockResolvedValueOnce({ activeOrderId: order.id }).mockResolvedValueOnce(order);
    jest.spyOn(service as any, 'resolveOrderMenu').mockResolvedValue([
      { id: 'tea', basePricePaise: 1000, gstRate: 5, gstMode: 'exclusive' },
    ]);
    const result = await service.createOrSyncOrder(actor, {
      orderType: 'dine_in', tableId: 'tbl', clientOrderId: order.clientOrderId,
      items: [{ itemId: 'tea', quantity: 1 }],
    }, 'live', true);
    expect(result).toEqual({ order, items: [], deduplicated: true });
    expect(manager.findOne).toHaveBeenLastCalledWith(OrderEntity, {
      where: { tenantId: actor.tenantId, outletId: actor.outletId, clientOrderId: order.clientOrderId },
    });
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('releases only the table still linked to a fully voided KOT', async () => {
    manager.findOne.mockResolvedValue({ status: 'kot_sent', totalPaise: 0, paidPaise: 0, tableId: 'tbl', version: 2 });
    manager.query.mockResolvedValue([{ blocked: false }]);
    await expect(service.closeEmptyOrder(actor, 'ord')).resolves.toMatchObject({ status: 'void' });
    expect(manager.update).toHaveBeenCalledWith(TableEntity,
      { tenantId: actor.tenantId, outletId: actor.outletId, activeOrderId: 'ord' },
      { status: 'free', activeOrderId: null });
  });

  it('rejects a stale close request even when the new item is free', async () => {
    manager.findOne.mockResolvedValue({ status: 'open', totalPaise: 0, paidPaise: 0 });
    manager.query.mockResolvedValue([{ blocked: true }]);
    await expect(service.closeEmptyOrder(actor, 'ord')).rejects.toThrow(/refresh/i);
    expect(manager.save).not.toHaveBeenCalled();
    expect(manager.update).not.toHaveBeenCalled();
  });

  it('rejects merging a table into itself or across outlets', async () => {
    await expect(
      service.mergeTables(actor, { sourceTableId: 'tbl-1', targetTableId: 'tbl-1' }),
    ).rejects.toThrow(BadRequestException);

    manager.findOne
      .mockResolvedValueOnce({ id: 'tbl-1', outletId: 'o-1', status: 'free' })
      .mockResolvedValueOnce({ id: 'tbl-2', outletId: 'o-2', status: 'free' });

    await expect(
      service.mergeTables(actor, { sourceTableId: 'tbl-1', targetTableId: 'tbl-2' }),
    ).rejects.toThrow(/outlets/i);
  });

  it('merges active orders, recalculates target totals, and reassigns KOTs', async () => {
    const srcTable = { id: 'tbl-1', outletId: 'o-1', status: 'running', activeOrderId: 'ord-src', mergedIntoTableId: null };
    const tgtTable = { id: 'tbl-2', outletId: 'o-1', status: 'running', activeOrderId: 'ord-tgt', mergedIntoTableId: null };
    const tgtOrder = {
      id: 'ord-tgt',
      tenantId: 't-1',
      discountType: 'none',
      discountValue: 0,
      serviceChargeRate: 0,
      subtotalPaise: 0,
      discountPaise: 0,
      serviceChargePaise: 0,
      gstPaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      roundOffPaise: 0,
      totalPaise: 0,
    };

    manager.findOne
      .mockResolvedValueOnce(srcTable)
      .mockResolvedValueOnce(tgtTable)
      .mockResolvedValueOnce(tgtOrder);
    manager.find.mockResolvedValueOnce([
      { unitPricePaise: 20000, quantity: 1, gstRate: 5, gstMode: 'exclusive', isVoided: false },
      { unitPricePaise: 10000, quantity: 2, gstRate: 5, gstMode: 'exclusive', isVoided: false },
    ]);

    await service.mergeTables(actor, { sourceTableId: 'tbl-1', targetTableId: 'tbl-2' });

    expect(manager.update).toHaveBeenCalledWith(
      OrderItemEntity,
      { orderId: 'ord-src', tenantId: 't-1' },
      { orderId: 'ord-tgt' },
    );
    expect(tgtOrder.subtotalPaise).toBe(40000);
    expect(tgtOrder.totalPaise).toBe(42000);
    expect(srcTable.mergedIntoTableId).toBe('tbl-2');
    expect(srcTable.activeOrderId).toBeNull();
  });

  it('rejects transferring items from a settled order', async () => {
    manager.findOne.mockResolvedValueOnce({ id: 'ord-1', tenantId: 't-1', status: 'settled' });

    await expect(
      service.transferItems(actor, 'ord-1', { targetTableId: 'tbl-2', orderItemIds: ['item-1'] }),
    ).rejects.toThrow(BadRequestException);
  });

  it('transfers all items, voids empty source order, frees source table, and moves KOTs', async () => {
    const srcOrder: Partial<OrderEntity> = {
      id: 'ord-src',
      tenantId: 't-1',
      outletId: 'o-1',
      tableId: 'tbl-1',
      status: 'kot_sent',
      discountType: 'none',
      discountValue: 0,
      serviceChargeRate: 0,
    };
    const tgtTable: Partial<TableEntity> = {
      id: 'tbl-2',
      tenantId: 't-1',
      outletId: 'o-1',
      status: 'free',
      activeOrderId: null,
    };
    const tgtOrder: Partial<OrderEntity> = {
      id: 'ord-tgt',
      tenantId: 't-1',
      outletId: 'o-1',
      tableId: 'tbl-2',
      status: 'open',
      discountType: 'none',
      discountValue: 0,
      serviceChargeRate: 0,
    };

    manager.findOne
      .mockResolvedValueOnce(srcOrder)
      .mockResolvedValueOnce(tgtTable);
    manager.save
      .mockResolvedValueOnce(tgtOrder) // create targetOrder
      .mockResolvedValueOnce(tgtTable)
      .mockResolvedValueOnce(srcOrder)
      .mockResolvedValueOnce(tgtOrder);
    manager.find
      .mockResolvedValueOnce([]) // remaining items on srcOrder = 0
      .mockResolvedValueOnce([
        { id: 'item-1', unitPricePaise: 30000, quantity: 1, gstRate: 5, gstMode: 'exclusive', isVoided: false },
      ]);

    const res = await service.transferItems(actor, 'ord-src', {
      targetTableId: 'tbl-2',
      orderItemIds: ['item-1'],
    });

    expect(res).toEqual({ sourceOrderId: 'ord-src', targetOrderId: 'ord-tgt' });
    expect(srcOrder.status).toBe('void');
    expect(srcOrder.voidReason).toBe('All items transferred');
    expect(tgtOrder.totalPaise).toBe(31500);
  });

  it('splits bill by person and by item with exact paise reconciliation', async () => {
    orderRepo.findOne.mockResolvedValue({ id: 'ord-1', tenantId: 't-1', totalPaise: 10001 });
    const byPerson = await service.splitBill(actor, 'ord-1', { mode: 'by_person', peopleCount: 3 });
    expect((byPerson as { shares: number[] }).shares).toEqual([3334, 3334, 3333]);

    orderItemRepo.find.mockResolvedValue([
      { id: 'i-1', totalPaise: 6000 },
      { id: 'i-2', totalPaise: 4001 },
    ]);
    const byItem = await service.splitBill(actor, 'ord-1', { mode: 'by_item', orderItemIds: ['i-1'] });
    expect(byItem).toEqual({ mode: 'by_item', selectedTotalPaise: 6000, remainingTotalPaise: 4001 });
  });

  it('rolls back transferItems when an invalid itemId is provided', async () => {
    manager.findOne
      .mockResolvedValueOnce({ id: 'ord-src', tenantId: 't-1', outletId: 'o-1', status: 'open' })
      .mockResolvedValueOnce({ id: 'tbl-2', tenantId: 't-1', outletId: 'o-1', status: 'running', activeOrderId: 'ord-tgt' })
      .mockResolvedValueOnce({ id: 'ord-tgt', tenantId: 't-1', outletId: 'o-1', status: 'open' });
    manager.update.mockResolvedValueOnce({ affected: 0 });

    await expect(
      service.transferItems(actor, 'ord-src', { targetTableId: 'tbl-2', orderItemIds: ['missing-item'] }),
    ).rejects.toThrow(/not found/i);
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('syncOrderItems preserves kotSentQty on existing lines and adds new items with kotSentQty 0', async () => {
    const runningOrder: Partial<OrderEntity> = {
      id: 'ord-run',
      tenantId: 't-1',
      outletId: 'o-1',
      status: 'kot_sent',
      discountType: 'none',
      discountValue: 0,
      serviceChargeRate: 0,
    };
    const existingItem = {
      id: 'oi-1',
      itemId: 'menu-1',
      itemName: 'Paneer Tikka',
      variantName: null,
      notes: null,
      kitchenStation: 'main',
      unitPricePaise: 20000,
      quantity: 1,
      kotSentQty: 1,
      gstRate: 5,
      gstMode: 'exclusive',
      isVoided: false,
    };
    const menuItems = [
      { id: 'menu-1', name: 'Paneer Tikka', basePricePaise: 20000, gstRate: 5, gstMode: 'exclusive', kitchenStation: 'main' },
      { id: 'menu-2', name: 'Masala Chaas', basePricePaise: 6000, gstRate: 5, gstMode: 'exclusive', kitchenStation: 'main' },
    ];

    manager.findOne.mockResolvedValueOnce(runningOrder);
    manager.find
      .mockResolvedValueOnce([existingItem])
      .mockResolvedValueOnce(menuItems);

    const res = await service.syncOrderItems(actor, 'ord-run', {
      items: [
        { itemId: 'menu-1', quantity: 2 }, // increased from 1 -> 2
        { itemId: 'menu-2', quantity: 1 }, // brand new item
      ],
    });

    expect(res.items).toHaveLength(2);
    expect(res.items[0].quantity).toBe(2);
    expect(res.items[0].kotSentQty).toBe(1); // preserved so delta KOT = 1
    expect(res.items[1].quantity).toBe(1);
    expect(res.items[1].kotSentQty).toBe(0); // new item so delta KOT = 1
    expect(res.order.totalPaise).toBe(48300); // (40000 + 6000) * 1.05 = 48300
  });
});
