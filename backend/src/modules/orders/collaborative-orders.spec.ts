import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { PermissionKey } from '../auth/constants/permissions.constant';
import { AuthenticatedUser } from '../auth/decorators/auth.decorators';
import { KotEntity } from '../kot/entities/kot.entity';
import { MenuItemEntity } from '../menu/entities/menu-item.entity';
import { AreaEntity } from './entities/area.entity';
import { OrderActivityEntity } from './entities/order-activity.entity';
import { OrderItemEntity } from './entities/order-item.entity';
import { OrderEntity } from './entities/order.entity';
import { TableEntity } from './entities/table.entity';
import { OrdersService } from './orders.service';

describe('Collaborative Table Ordering System (3 Waiters + 1 Manager + 1 Kitchen KDS)', () => {
  const tenantA = 'tenant-hotelwise-a';
  const tenantB = 'tenant-hotelwise-b';
  const outletA = 'outlet-main-a';

  const waiter1: AuthenticatedUser = {
    userId: 'waiter-1',
    tenantId: tenantA,
    outletId: outletA,
    roleId: 'role-waiter',
    roleName: 'Waiter',
    name: 'Waiter 1 (Raj)',
    permissions: [PermissionKey.CREATE_ORDER],
  };

  const waiter2: AuthenticatedUser = {
    userId: 'waiter-2',
    tenantId: tenantA,
    outletId: outletA,
    roleId: 'role-waiter',
    roleName: 'Waiter',
    name: 'Waiter 2 (Priya)',
    permissions: [PermissionKey.CREATE_ORDER],
  };

  const waiter3: AuthenticatedUser = {
    userId: 'waiter-3',
    tenantId: tenantA,
    outletId: outletA,
    roleId: 'role-waiter',
    roleName: 'Waiter',
    name: 'Waiter 3 (Aman)',
    permissions: [PermissionKey.CREATE_ORDER],
  };

  const manager: AuthenticatedUser = {
    userId: 'manager-1',
    tenantId: tenantA,
    outletId: outletA,
    roleId: 'role-manager',
    roleName: 'Manager',
    name: 'Manager (Jaydeep)',
    permissions: [
      PermissionKey.CREATE_ORDER,
      PermissionKey.SETTLE_BILL,
      PermissionKey.GIVE_DISCOUNT,
      PermissionKey.VOID_BILL,
    ],
  };

  const otherTenantWaiter: AuthenticatedUser = {
    userId: 'waiter-other',
    tenantId: tenantB,
    outletId: 'outlet-other',
    roleId: 'role-waiter',
    roleName: 'Waiter',
    name: 'Other Tenant Waiter',
    permissions: [PermissionKey.CREATE_ORDER],
  };

  function createHarness() {
    const tables: TableEntity[] = [
      {
        id: 'table-05',
        tenantId: tenantA,
        outletId: outletA,
        areaId: 'area-1',
        code: 'T-05',
        name: 'Table 05',
        capacity: 4,
        status: 'free',
        activeOrderId: null,
        mergedIntoTableId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TableEntity,
    ];
    const areas: AreaEntity[] = [
      { id: 'area-1', tenantId: tenantA, outletId: outletA, name: 'Main Hall' } as AreaEntity,
    ];
    const menuItems: MenuItemEntity[] = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        tenantId: tenantA,
        outletId: outletA,
        name: 'Paneer Tikka',
        basePricePaise: 28000,
        gstRate: 5,
        gstMode: 'exclusive',
        kitchenStation: 'tandoor',
      } as MenuItemEntity,
      {
        id: '22222222-2222-4222-8222-222222222222',
        tenantId: tenantA,
        outletId: outletA,
        name: 'Garlic Naan',
        basePricePaise: 7000,
        gstRate: 5,
        gstMode: 'exclusive',
        kitchenStation: 'tandoor',
      } as MenuItemEntity,
      {
        id: '33333333-3333-4333-8333-333333333333',
        tenantId: tenantA,
        outletId: outletA,
        name: 'Dal Makhani',
        basePricePaise: 26000,
        gstRate: 5,
        gstMode: 'exclusive',
        kitchenStation: 'main',
      } as MenuItemEntity,
      {
        id: '44444444-4444-4444-8444-444444444444',
        tenantId: tenantA,
        outletId: outletA,
        name: 'Jeera Rice',
        basePricePaise: 16000,
        gstRate: 5,
        gstMode: 'exclusive',
        kitchenStation: 'main',
      } as MenuItemEntity,
      {
        id: '55555555-5555-4555-8555-555555555555',
        tenantId: tenantA,
        outletId: outletA,
        name: 'Gulab Jamun',
        basePricePaise: 12000,
        gstRate: 5,
        gstMode: 'exclusive',
        kitchenStation: 'dessert',
      } as MenuItemEntity,
    ];

    const orders: OrderEntity[] = [];
    const orderItems: OrderItemEntity[] = [];
    const kots: KotEntity[] = [];
    const activities: OrderActivityEntity[] = [];
    let idSeq = 1;
    const nextId = (prefix: string) => `${prefix}-${idSeq++}`;

    const matchesWhere = (row: Record<string, any>, where: Record<string, any>): boolean => {
      return Object.entries(where).every(([k, v]) => {
        if (v && typeof v === 'object' && '_type' in v) {
          if (v._type === 'in') return v._value.includes(row[k]);
          if (v._type === 'not') {
            if (v._value && typeof v._value === 'object' && v._value._type === 'in') {
              return !v._value._value.includes(row[k]);
            }
            return row[k] !== v._value;
          }
        }
        return row[k] === v;
      });
    };

    const collectionFor = (entity: unknown): any[] => {
      if (entity === OrderEntity) return orders;
      if (entity === OrderItemEntity) return orderItems;
      if (entity === TableEntity) return tables;
      if (entity === AreaEntity) return areas;
      if (entity === MenuItemEntity) return menuItems;
      if (entity === KotEntity) return kots;
      if (entity === OrderActivityEntity) return activities;
      throw new Error(`Unsupported entity: ${String(entity)}`);
    };

    const applyDefaults = (entity: unknown, data: any) => {
      if (entity === OrderItemEntity) {
        return {
          kotSentQty: 0,
          isVoided: false,
          gstPaise: 0,
          totalPaise: 0,
          ...data,
        };
      }
      if (entity === OrderEntity) {
        return {
          version: 1,
          guestCount: 2,
          subtotalPaise: 0,
          discountPaise: 0,
          serviceChargePaise: 0,
          gstPaise: 0,
          cgstPaise: 0,
          sgstPaise: 0,
          roundOffPaise: 0,
          totalPaise: 0,
          paidPaise: 0,
          cancellationStatus: 'none',
          reprintCount: 0,
          ...data,
        };
      }
      return { ...data };
    };

    const makeRepo = (entity: unknown) => ({
      create: jest.fn((data: any) => {
        const obj = applyDefaults(entity, data);
        Object.defineProperty(obj, '__entity', { value: entity, enumerable: false });
        return obj;
      }),
      save: jest.fn(async (data: any) => {
        const list = collectionFor(entity);
        const arr = Array.isArray(data) ? data : [data];
        for (const row of arr) {
          if (!row.id) row.id = nextId('row');
          if (!row.createdAt) row.createdAt = new Date();
          row.updatedAt = new Date();
          if (entity === OrderItemEntity && row.isVoided === undefined) row.isVoided = false;
          if (!row.__entity) {
            Object.defineProperty(row, '__entity', { value: entity, enumerable: false });
          }
          const idx = list.findIndex((r) => r.id === row.id);
          if (idx >= 0) {
            list[idx] = row;
          } else {
            list.push(row);
          }
        }
        return Array.isArray(data) ? arr : arr[0];
      }),
      update: jest.fn(async (where: Record<string, any>, patch: Record<string, any>) => {
        const list = collectionFor(entity);
        for (const row of list) {
          if (matchesWhere(row, where)) {
            const values = { ...patch };
            if (typeof values.kotSentQty === 'function' && values.kotSentQty() === '"quantity"') {
              values.kotSentQty = row.quantity;
            }
            Object.assign(row, values, { updatedAt: new Date() });
          }
        }
        return { affected: 1 };
      }),
      find: jest.fn(async (opts?: any) => {
        const list = collectionFor(entity);
        if (!opts?.where) return [...list];
        return list.filter((r) => matchesWhere(r, opts.where));
      }),
      findOne: jest.fn(async (opts: any) => {
        const list = collectionFor(entity);
        return list.find((r) => matchesWhere(r, opts.where)) ?? null;
      }),
      remove: jest.fn(async (row: any) => {
        const list = collectionFor(entity);
        const idx = list.findIndex((r) => r.id === row.id);
        if (idx >= 0) list.splice(idx, 1);
        return row;
      }),
    });

    const inferEntity = (row: any): unknown => {
      if (row?.__entity) return row.__entity;
      if ('kotNumber' in row) return KotEntity;
      if ('orderNumber' in row) return OrderEntity;
      if ('itemName' in row && 'kotSentQty' in row) return OrderItemEntity;
      if ('capacity' in row && 'code' in row) return TableEntity;
      if ('actorName' in row && 'summary' in row) return OrderActivityEntity;
      return undefined;
    };

    const managerFacade: any = {
      query: jest.fn().mockResolvedValue([]),
      create: jest.fn((entity: unknown, data: any) => makeRepo(entity).create(data)),
      save: jest.fn((entityOrRow: unknown, maybeRow?: any) => {
        if (maybeRow !== undefined) return makeRepo(entityOrRow).save(maybeRow);
        const first = Array.isArray(entityOrRow) ? entityOrRow[0] : entityOrRow;
        const target = typeof entityOrRow === 'function' ? entityOrRow : inferEntity(first);
        return makeRepo(target).save(entityOrRow);
      }),
      update: jest.fn((entity: unknown, where: any, patch: any) =>
        makeRepo(entity).update(where, patch),
      ),
      find: jest.fn((entity: unknown, opts?: any) => makeRepo(entity).find(opts)),
      findOne: jest.fn((entity: unknown, opts: any) => makeRepo(entity).findOne(opts)),
      remove: jest.fn((entityOrRow: unknown, maybeRow?: any) => {
        if (maybeRow !== undefined) return makeRepo(entityOrRow).remove(maybeRow);
        const target = inferEntity(entityOrRow);
        return makeRepo(target).remove(entityOrRow);
      }),
    };

    const dataSource: any = {
      manager: managerFacade,
      transaction: jest.fn(async (fn: (m: any) => Promise<any>) => fn(managerFacade)),
    };

    const auditLogService: any = { log: jest.fn(async () => undefined) };

    const dispatchedKots: KotEntity[] = [];
    const kotService: any = {
      publishKot: jest.fn(),
      saveOrderKots: jest.fn(
        async (
          _manager: unknown,
          tenantId: string,
          outletId: string,
          orderId: string,
          items: OrderItemEntity[],
        ) => {
          const byStation = new Map<string, Array<{ item: OrderItemEntity; deltaQty: number }>>();
          for (const item of items) {
            const deltaQty = item.quantity - item.kotSentQty;
            if (!item.isVoided && deltaQty > 0) {
              const st = item.kitchenStation || 'main';
              byStation.set(st, [...(byStation.get(st) || []), { item, deltaQty }]);
            }
          }
          const created: KotEntity[] = [];
          for (const [station, stationDeltas] of byStation.entries()) {
            const kot: KotEntity = {
              id: nextId('kot'),
              tenantId,
              outletId,
              orderId,
              tableId: 'table-05',
              kotNumber: `KOT-${kots.length + 1}`,
              kitchenStation: station,
              status: 'new',
              isVoidKot: false,
              paymentMode: 'live',
              reprintCount: 0,
              items: stationDeltas.map((sd) => ({
                orderItemId: sd.item.id,
                itemName: sd.item.itemName,
                variantName: sd.item.variantName ?? null,
                quantity: sd.deltaQty,
                notes: sd.item.notes ?? null,
                isVoid: false,
              })),
              createdAt: new Date(),
              updatedAt: new Date(),
            } as KotEntity;
            kots.push(kot);
            dispatchedKots.push(kot);
            created.push(kot);
          }
          return created;
        },
      ),
      saveVoidKot: jest.fn(async () => null),
    };

    const ordersGateway: any = {
      emitOrderSnapshot: jest.fn(),
      emitTableUpdated: jest.fn(),
      emitOrderActivity: jest.fn(),
      emitKotUpdated: jest.fn(),
    };

    const service = new OrdersService(
      dataSource,
      auditLogService,
      kotService,
      makeRepo(AreaEntity) as any,
      makeRepo(TableEntity) as any,
      makeRepo(OrderEntity) as any,
      makeRepo(OrderItemEntity) as any,
      makeRepo(MenuItemEntity) as any,
      makeRepo(OrderActivityEntity) as any,
      makeRepo(KotEntity) as any,
      ordersGateway,
    );

    return { service, orders, orderItems, tables, kots, activities, ordersGateway, dispatchedKots, managerFacade };
  }

  it('protects matched tables and opens a single bill with the checked-in party size', async () => {
    const { service, managerFacade } = createHarness();
    const floorStatus = async () => (await service.listLiveTables(manager.tenantId, outletA))
      .tables.find(t => t.id === 'table-05')?.status;
    managerFacade.query.mockResolvedValue([{table_id: 'table-05', guests: null}]);
    expect(await floorStatus()).toBe('reserved');
    await expect(service.openOrJoinTableOrder(waiter1, 'table-05')).rejects.toThrow('Table held');
    managerFacade.query.mockResolvedValue([{table_id: 'table-05', guests: 3}]);
    expect(await floorStatus()).toBe('seated');
    const first = await service.openOrJoinTableOrder(waiter1, 'table-05', {guestCount: 2});
    expect(first.order.guestCount).toBe(3);
    expect(await floorStatus()).toBe('running');
    expect((await service.openOrJoinTableOrder(waiter2, 'table-05')).order.id).toBe(first.order.id);
  });

  it('coordinates Waiter 1, Waiter 2, Waiter 3, Kitchen incremental KOTs, Manager reception view & single invoice', async () => {
    const { service, kots, ordersGateway } = createHarness();

    // Waiter 1 opens Table 05 and adds 2 items
    const open1 = await service.openOrJoinTableOrder(waiter1, 'table-05', {
      guestCount: 4,
      items: [
        { itemId: '11111111-1111-4111-8111-111111111111', quantity: 1 }, // Paneer Tikka
        { itemId: '22222222-2222-4222-8222-222222222222', quantity: 2 }, // Garlic Naan
      ],
    });
    expect(open1.created).toBe(true);
    expect(open1.items).toHaveLength(2);
    expect(open1.order.version).toBeGreaterThanOrEqual(1);
    const sharedOrderId = open1.order.id;

    // Kitchen receives KOT #1 for Waiter 1's 2 items
    const kot1Res = await service.sendKot(waiter1, sharedOrderId);
    expect(kot1Res.kots).toHaveLength(1);
    expect(kot1Res.kots[0].items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ itemName: 'Paneer Tikka', quantity: 1 }),
        expect.objectContaining({ itemName: 'Garlic Naan', quantity: 2 }),
      ]),
    );

    // Waiter 2 opens the SAME Table 05 and adds 3 more items (must NOT overwrite Waiter 1!)
    const join2 = await service.openOrJoinTableOrder(waiter2, 'table-05');
    expect(join2.created).toBe(false);
    expect(join2.order.id).toBe(sharedOrderId);

    const add2 = await service.addItemsToOrder(waiter2, sharedOrderId, {
      items: [
        { itemId: '33333333-3333-4333-8333-333333333333', quantity: 1 }, // Dal Makhani (main)
        { itemId: '44444444-4444-4444-8444-444444444444', quantity: 1 }, // Jeera Rice (main)
        { itemId: '55555555-5555-4555-8555-555555555555', quantity: 2 }, // Gulab Jamun (dessert)
      ],
    });
    expect(add2.items).toHaveLength(5);
    expect(add2.items.find((i) => i.itemName === 'Dal Makhani')?.addedByName).toBe(
      'Waiter 2 (Priya)',
    );

    // Kitchen receives incremental KOT for ONLY Waiter 2's 3 new items (no duplicates!)
    const kot2Res = await service.sendKot(waiter2, sharedOrderId);
    const kot2ItemNames = kot2Res.kots.flatMap((k) => k.items.map((it) => it.itemName));
    expect(kot2ItemNames.sort()).toEqual(['Dal Makhani', 'Gulab Jamun', 'Jeera Rice']);
    expect(kot2ItemNames).not.toContain('Paneer Tikka');
    expect(kot2ItemNames).not.toContain('Garlic Naan');

    // Waiter 3 edits quantity of Paneer Tikka from 1 -> 3 and adds kitchen note
    const paneerItem = add2.items.find((i) => i.itemName === 'Paneer Tikka')!;
    const currentSnap = await service.getCollaborativeOrder(waiter3.tenantId, sharedOrderId);
    const staleVersion = currentSnap.order.version - 1;

    // Optimistic concurrency rejection when Waiter passes stale version
    await expect(
      service.editOrderItem(waiter3, sharedOrderId, paneerItem.id, {
        expectedVersion: staleVersion,
        quantity: 2,
      }),
    ).rejects.toThrow(ConflictException);

    const edit3 = await service.editOrderItem(waiter3, sharedOrderId, paneerItem.id, {
      expectedVersion: currentSnap.order.version,
      quantity: 3,
      notes: 'Extra charred',
    });
    const updatedPaneer = edit3.items.find((i) => i.id === paneerItem.id)!;
    expect(updatedPaneer.quantity).toBe(3);
    expect(updatedPaneer.notes).toBe('Extra charred');
    expect(updatedPaneer.updatedByName).toBe('Waiter 3 (Aman)');

    // Kitchen receives incremental KOT for ONLY the +2 additional Paneer Tikka
    const kot3Res = await service.sendKot(waiter3, sharedOrderId);
    expect(kot3Res.kots).toHaveLength(1);
    expect(kot3Res.kots[0].items).toEqual([
      expect.objectContaining({ itemName: 'Paneer Tikka', quantity: 2, notes: 'Extra charred' }),
    ]);

    // Manager reception view sees all 5 items on Table 05 under a SINGLE order
    const liveFloor = await service.listLiveTables(manager.tenantId, outletA);
    const table05 = liveFloor.tables.find((t) => t.id === 'table-05')!;
    expect(table05.activeOrder?.id).toBe(sharedOrderId);
    expect(table05.activeOrder?.itemCount).toBe(9); // 3+2+1+1+2 = 9 qty across 5 lines
    expect(kots.length).toBe(4); // KOT1 (tandoor), KOT2 (main), KOT3 (dessert), KOT4 (tandoor +2)

    // Real-time broadcasts emitted to tenant/outlet
    expect(ordersGateway.emitOrderSnapshot).toHaveBeenCalled();
    expect(ordersGateway.emitTableUpdated).toHaveBeenCalled();

    // Activity trail captures every waiter action
    const trail = await service.listOrderActivities(manager.tenantId, sharedOrderId);
    expect(trail.map((a) => a.action)).toEqual(
      expect.arrayContaining(['order_opened', 'item_added', 'qty_updated', 'note_updated', 'kot_sent']),
    );

    // Waiter cannot remove KOT-sent items directly without Manager permission
    await expect(
      service.removeOrderItem(waiter1, sharedOrderId, paneerItem.id),
    ).rejects.toThrow(ForbiddenException);

    // Waiter requests cancellation -> Manager sees pending_approval -> Manager rejects, then bills single invoice
    const voidReq = await service.requestOrderVoid(waiter1, sharedOrderId, 'Guest thought of leaving');
    expect(voidReq.cancellationStatus).toBe('pending_approval');

    const rejected = await service.rejectOrderVoid(manager, sharedOrderId, 'Guest decided to stay');
    expect(rejected.cancellationStatus).toBe('rejected');

    const billed = await service.markBilled(manager, sharedOrderId);
    expect(billed.id).toBe(sharedOrderId);
    expect(billed.status).toBe('billed');

    // Tenant isolation: Tenant B cannot inspect or touch Tenant A's table or order
    await expect(service.openOrJoinTableOrder(otherTenantWaiter, 'table-05')).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.getCollaborativeOrder(tenantB, sharedOrderId)).rejects.toThrow(
      NotFoundException,
    );
  });
});
