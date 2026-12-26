import { priceBill, applyBillDetails, BillDetails } from './bill-details';
import { ticketReference } from '../../common/ticket-reference';
import {checkWalkIn, tableHolds} from './table-booking';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import { Between, DataSource, EntityManager, In, IsNull, Not, Repository } from 'typeorm';
import { GstMode, GstRate } from '../../common/money.util';
import { PermissionKey } from '../auth/constants/permissions.constant';
import { AuthenticatedUser } from '../auth/decorators/auth.decorators';
import { AuditLogService } from '../auth/services/audit-log.service';
import { KotEntity } from '../kot/entities/kot.entity';
import { KotService } from '../kot/kot.service';
import { CategoryEntity } from '../menu/entities/category.entity';
import { MenuItemEntity } from '../menu/entities/menu-item.entity';
import { OrdersGateway } from '../realtime/orders.gateway';
import {
  AddOrderItemsDto,
  ApplyDiscountDto,
  CreateOrderDto,
  EditOrderItemDto,
  MergeTablesDto,
  OpenTableOrderDto,
  SplitBillDto,
  TransferItemsDto,
  UpdateOrderItemsDto,
} from './dto/orders.dto';
import {
  activityView, areaView, billFields, itemFields, orderActivityFields, orderSnapshot,
  pick, registerView, tableFields, tableView,
} from './order-response';
import { AreaEntity } from './entities/area.entity';
import { OrderActivityAction, OrderActivityEntity } from './entities/order-activity.entity';
import { OrderItemEntity } from './entities/order-item.entity';
import { OrderEntity } from './entities/order.entity';
import { TableEntity } from './entities/table.entity';
import {
  assertOrderTransition,
  calculateOrderTotals,
  splitBillByItems,
  splitBillByPerson,
} from './order-math.util';

// A cancellation ticket is history, not evidence of an active kitchen line.
function resetUnsent(order:OrderEntity, items:Pick<OrderItemEntity,'quantity'|'kotSentQty'>[]) {
  if(order.status==='kot_sent' && !items.some(item=>item.quantity>0 && item.kotSentQty>0)) order.status='open';
}

@Injectable()
export class OrdersService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly auditLogService: AuditLogService,
    private readonly kotService: KotService,
    @InjectRepository(AreaEntity)
    private readonly areaRepo: Repository<AreaEntity>,
    @InjectRepository(TableEntity)
    private readonly tableRepo: Repository<TableEntity>,
    @InjectRepository(OrderEntity)
    private readonly orderRepo: Repository<OrderEntity>,
    @InjectRepository(OrderItemEntity)
    private readonly orderItemRepo: Repository<OrderItemEntity>,
    @InjectRepository(MenuItemEntity)
    private readonly menuItemRepo: Repository<MenuItemEntity>,
    @Optional()
    @InjectRepository(OrderActivityEntity)
    private readonly orderActivityRepo?: Repository<OrderActivityEntity>,
    @Optional()
    @InjectRepository(KotEntity)
    private readonly kotRepo?: Repository<KotEntity>,
    @Optional()
    private readonly ordersGateway?: OrdersGateway,
  ) {}

  private actorName(actor: AuthenticatedUser): string {
    return (actor.name && actor.name.trim()) || actor.roleName || 'Staff';
  }

  private async logActivity(
    manager: EntityManager,
    params: {
      tenantId: string;
      outletId: string;
      orderId: string;
      tableId?: string | null;
      actor: AuthenticatedUser;
      action: OrderActivityAction;
      itemId?: string | null;
      itemName?: string | null;
      previousValue?: Record<string, unknown> | null;
      newValue?: Record<string, unknown> | null;
      summary: string;
    },
  ): Promise<OrderActivityEntity | null> {
    if (!this.orderActivityRepo && !manager) return null;
    try {
      const created = manager.create(OrderActivityEntity, {
        tenantId: params.tenantId,
        outletId: params.outletId,
        orderId: params.orderId,
        tableId: params.tableId ?? null,
        actorUserId: params.actor.userId,
        actorName: this.actorName(params.actor),
        actorRole: params.actor.roleName,
        action: params.action,
        itemId: params.itemId ?? null,
        itemName: params.itemName ?? null,
        previousValue: params.previousValue ?? null,
        newValue: params.newValue ?? null,
        summary: params.summary.slice(0, 280),
      });
      return await manager.save(OrderActivityEntity, created);
    } catch {
      return null;
    }
  }

  private async recalculateOrderWithManager(
    manager: EntityManager,
    order: OrderEntity,
    actor: AuthenticatedUser,
  ): Promise<{ order: OrderEntity; items: OrderItemEntity[] }> {
    const pending = await manager.query(
      `SELECT 1 FROM payments WHERE tenant_id=$1 AND order_id=$2
       AND provider IN ('direct_upi','razorpay_pos_qr') AND status='pending' LIMIT 1`,
      [actor.tenantId, order.id],
    );
    if (pending.length) throw new ConflictException('QR payment pending. Resolve the payment before changing items.');
    const activeItems = await priceBill(manager, order, actor);
    order.version = (order.version || 1) + 1;
    order.lastEditedByUserId = actor.userId;
    order.lastEditedByName = this.actorName(actor);
    order.lastEditedAt = new Date();
    resetUnsent(order,activeItems);
    const savedOrder = await manager.save(OrderEntity, order);
    return { order: savedOrder, items: activeItems };
  }

  async getCollaborativeOrder(tenantId: string, orderId: string, inspector = false) {
    const snapshot = await this.readSnapshot(tenantId, orderId, inspector);
    return inspector ? snapshot : registerView(snapshot);
  }

  private async readSnapshot(tenantId: string, orderId: string, includeHistory: boolean) {
    const order = await this.findOrderOrThrow(tenantId, orderId);
    const [items, table, kots, activities] = await Promise.all([
      this.orderItemRepo.find({
        select: [...itemFields],
        where: { tenantId, orderId: order.id, isVoided: false },
        order: { createdAt: 'ASC' },
      }),
      order.tableId
        ? this.tableRepo.findOne({ select: [...tableFields], where: { id: order.tableId, tenantId } })
        : null,
      includeHistory && this.kotRepo
        ? this.kotRepo.find({
            select: ['id', 'kotNumber', 'kitchenStation', 'status', 'items'],
            where: { tenantId, orderId: order.id },
            order: { createdAt: 'DESC' },
          })
        : [],
      this.orderActivityRepo
        ? this.orderActivityRepo.find({
            select: [...orderActivityFields],
            where: { tenantId, orderId: order.id },
            order: { createdAt: 'DESC' },
            take: 50,
          })
        : [],
    ]);
    resetUnsent(order,items);
    return orderSnapshot(order, table, items, kots, activities);
  }

  private async updatedRegister(tenantId: string, outletId: string, orderId: string) {
    const snapshot = await this.readSnapshot(tenantId, orderId, !!this.ordersGateway);
    await this.broadcastCollaborativeUpdate(tenantId, outletId, orderId, snapshot);
    return registerView(snapshot);
  }

  private async broadcastCollaborativeUpdate(
    tenantId: string, outletId: string, orderId: string, current?: ReturnType<typeof orderSnapshot>,
  ) {
    if (!this.ordersGateway) return;
    try {
      const snapshot = current ?? await this.readSnapshot(tenantId, orderId, true);
      this.ordersGateway.emitOrderSnapshot(tenantId, outletId, snapshot);
      if (snapshot.table) {
        this.ordersGateway.emitTableUpdated(tenantId, outletId, { table: snapshot.table });
      }
      if (snapshot.activities[0]) {
        this.ordersGateway.emitOrderActivity(tenantId, outletId, { ...snapshot.activities[0], orderId });
      }
    } catch {
      // A failed socket notification must not invalidate a committed order.
    }
  }

  private async floorTables(tenantId: string, outletId: string) {
    const [tables, holds] = await Promise.all([
      this.tableRepo.find({ where: { tenantId, outletId }, order: { code: 'ASC' } }),
      tableHolds(this.dataSource.manager, {tenantId, outletId}),
    ]);
    return tables.map(table => {
      const view = tableView(table);
      if (table.status !== 'free' || table.activeOrderId) return view;
      if (holds.get(table.id)) return {...view, status: 'seated' as const};
      if (holds.has(table.id) || holds.has(null)) return {...view, status: 'reserved' as const};
      return view;
    });
  }

  async listLiveTables(tenantId: string, outletId: string, register = false) {
    const [areas, tables, activeOrders] = await Promise.all([
      this.areaRepo.find({ where: { tenantId, outletId }, order: { sortOrder: 'ASC' } }),
      this.floorTables(tenantId, outletId),
      this.orderRepo.find({
        select: ['id', 'tableId', 'orderNumber', 'status', 'version', 'guestCount', 'totalPaise', 'lastEditedByName', 'cancellationStatus'],
        where: {
          tenantId,
          outletId,
          orderType: 'dine_in',
          status: Not(In(['settled', 'void'])),
        },
        order: { updatedAt: 'DESC' },
      }),
    ]);

    const orderIds = activeOrders.map((o) => o.id);
    const [items, kots, activities] =
      orderIds.length > 0
        ? await Promise.all([
            this.orderItemRepo.find({
              select: register ? ['orderId', 'quantity', 'kotSentQty'] :
                ['id', 'orderId', 'quantity', 'kotSentQty', 'itemName', 'addedByName'],
              where: { tenantId, orderId: In(orderIds), isVoided: false },
              order: { createdAt: 'ASC' },
            }),
            this.kotRepo
              ? this.kotRepo.find({
                  select: ['orderId', 'status'],
                  where: { tenantId, orderId: In(orderIds), isVoidKot:false },
                  order: { createdAt: 'DESC' },
                })
              : Promise.resolve([]),
            !register && this.orderActivityRepo
              ? this.orderActivityRepo.find({
                  select: [...orderActivityFields],
                  where: { tenantId, outletId },
                  order: { createdAt: 'DESC' },
                  take: 6,
                })
              : Promise.resolve([]),
          ])
        : [[], [], []];

    const itemsByOrder = new Map<string, OrderItemEntity[]>();
    for (const it of items) {
      const list = itemsByOrder.get(it.orderId) ?? [];
      list.push(it);
      itemsByOrder.set(it.orderId, list);
    }

    const latestKot = new Map<string, KotEntity>();
    for (const kot of kots) {
      if (!latestKot.has(kot.orderId)) latestKot.set(kot.orderId, kot);
    }

    const orderByTableId = new Map<string, OrderEntity>();
    const orderById = new Map<string, OrderEntity>();
    for (const o of activeOrders) {
      orderById.set(o.id, o);
      if (o.tableId && !orderByTableId.has(o.tableId)) {
        orderByTableId.set(o.tableId, o);
      }
    }

    const enrichedTables = tables.map((t) => {
      const ord =
        (t.activeOrderId ? orderById.get(t.activeOrderId) : undefined) ||
        orderByTableId.get(t.id) ||
        null;
      if (!ord) {
        return { ...t, activeOrder: null };
      }
      const ordItems = itemsByOrder.get(ord.id) ?? [];
      resetUnsent(ord,ordItems);
      const kot = ordItems.some(i=>i.kotSentQty>0) ? latestKot.get(ord.id) : undefined;
      const unsentKotCount = ordItems.reduce(
        (s, it) => s + Math.max(0, it.quantity - it.kotSentQty),
        0,
      );
      return {
        ...t,
        activeOrderId: ord.id,
        activeOrder: {
          ...pick(ord, ['id', 'orderNumber', 'status', 'version', 'guestCount', 'totalPaise', 'lastEditedByName', 'cancellationStatus']),
          itemCount: ordItems.reduce((s, it) => s + it.quantity, 0),
          unsentKotCount,
          ...(!register && {
            lineCount: ordItems.length,
            items: ordItems.slice(0, 3).map(item => pick(item, ['id', 'itemName', 'quantity', 'addedByName'])),
          }),
          kots: kot ? [{ status: kot.status }] : [],
        },
      };
    });

    return {
      areas: areas.map(areaView),
      tables: enrichedTables,
      recentActivities: activities.slice(0, 6).map(activityView),
    };
  }

  async listTables(tenantId: string, outletId: string) {
    const [areas, tables] = await Promise.all([
      this.areaRepo.find({ where: { tenantId, outletId }, order: { sortOrder: 'ASC' } }),
      this.floorTables(tenantId, outletId),
    ]);
    return { areas: areas.map(areaView), tables };
  }

  async createArea(
    actor: AuthenticatedUser,
    body: { name: string; outletId?: string },
  ) {
    const name = body.name?.trim();
    if (!name) throw new BadRequestException('Area name is required');
    const outletId = body.outletId || actor.outletId;
    const count = await this.areaRepo.count({ where: { tenantId: actor.tenantId, outletId } });
    return this.areaRepo.save(
      this.areaRepo.create({
        tenantId: actor.tenantId,
        outletId,
        name,
        sortOrder: count,
      }),
    );
  }

  async createTable(
    actor: AuthenticatedUser,
    body: { areaId: string; code: string; name: string; capacity?: number; outletId?: string },
  ) {
    const outletId = body.outletId || actor.outletId;
    const code = body.code?.trim();
    const name = body.name?.trim();
    if (!code || !name) throw new BadRequestException('Table code and name are required');
    const area = await this.areaRepo.findOne({
      where: { id: body.areaId, tenantId: actor.tenantId, outletId },
    });
    if (!area) throw new NotFoundException('Floor area not found for this outlet');
    const dup = await this.tableRepo.findOne({
      where: { tenantId: actor.tenantId, outletId, code },
    });
    if (dup) throw new BadRequestException(`Table code "${code}" already exists in this outlet`);
    return this.tableRepo.save(
      this.tableRepo.create({
        tenantId: actor.tenantId,
        outletId,
        areaId: area.id,
        code,
        name,
        capacity: Math.max(1, Number(body.capacity) || 4),
        status: 'free',
      }),
    );
  }

  async deleteTable(actor: AuthenticatedUser, tableId: string) {
    await this.dataSource.transaction(async manager=>{
      const table = await manager.findOne(TableEntity, {
        where: { id: tableId, tenantId: actor.tenantId, outletId:actor.outletId },lock:{mode:'pessimistic_write'},
      });
      if (!table) throw new NotFoundException('Table not found');
      const active = await manager.query(`SELECT id FROM reservations WHERE table_id=$1 AND status IN ('confirmed','seated','pending')
        AND reserved_at+expected_duration_minutes*interval '1 minute'>now() LIMIT 1`,[table.id]);
      if (table.status !== 'free' || active.length) throw new BadRequestException('Cannot delete an occupied or reserved table');
      await manager.remove(table);
    });
    return { deleted: true, id: tableId };
  }

  async updateTableStatus(
    actor: AuthenticatedUser,
    tableId: string,
    status: 'free' | 'running' | 'billed',
  ) {
    const allowed = ['free', 'running', 'billed'];
    if (!allowed.includes(status)) {
      throw new BadRequestException(`Invalid table status "${status}"`);
    }
    const table = await this.tableRepo.findOne({
      where: { id: tableId, tenantId: actor.tenantId },
    });
    if (!table) {
      throw new NotFoundException('Table not found');
    }
    table.status = status;
    if (status === 'free') {
      table.activeOrderId = null;
    }
    return this.tableRepo.save(table);
  }

  private checkAdjustments(actor: AuthenticatedUser, dto: CreateOrderDto | UpdateOrderItemsDto) {
    if ((dto.discountValue || dto.items.some((i) => i.itemDiscountPaise)) &&
        !actor.permissions.includes(PermissionKey.GIVE_DISCOUNT)) {
      throw new ForbiddenException('Missing give_discount permission');
    }
    if (dto.discountType === 'percent' && (dto.discountValue || 0) > 100) {
      throw new BadRequestException('Percent discount cannot exceed 100');
    }
  }

  // Order lines have a menu FK. Keep one-off items as archived snapshots so
  // their names, prices and tax rates survive retries without appearing for sale.
  private async resolveOrderMenu(actor: AuthenticatedUser, items: CreateOrderDto['items'], manager?: EntityManager) {
    const scope = { tenantId: actor.tenantId, outletId: actor.outletId };
    // Billing only needs pricing, tax and kitchen routing. Avoid loading menu photos.
    const select: (keyof MenuItemEntity)[] = ['id', 'name', 'basePricePaise', 'discountedPricePaise',
      'gstRate', 'gstMode', 'kitchenStation', 'deletedAt', 'subcategory'];
    const where = { ...scope, id: In(items.map((i) => i.itemId)) };
    if (!items.some((i) => i.customName)) {
      const rows = manager ? await manager.find(MenuItemEntity, { where, select, withDeleted: true }) :
        await this.menuItemRepo.find({ where, select, withDeleted: true });
      return rows.filter((row) => !row.deletedAt || row.subcategory === '__pos_custom__');
    }
    const resolve = async (em: EntityManager) => {
      const rows = await em.find(MenuItemEntity, { where, select, withDeleted: true });
      const snapshots = rows.filter((row) => !row.deletedAt || row.subcategory === '__pos_custom__');
      const byId = new Map(snapshots.map(row => [row.id, row]));
      let category: CategoryEntity | undefined;
      for (const item of items) {
        if (!item.customName) continue;
        const name = item.customName.trim();
        if (!name || !item.unitPricePaise || item.customGstRate === undefined) throw new BadRequestException('Invalid custom item');
        const saved = byId.get(item.itemId);
        if (saved) {
          if (saved.subcategory !== '__pos_custom__' || saved.name !== name || saved.gstRate !== item.customGstRate ||
              saved.basePricePaise !== item.unitPricePaise) throw new ConflictException('Custom item has changed');
          continue;
        }
        const deletedAt = new Date();
        category ??= await em.findOne(CategoryEntity, {
          where: { ...scope, name: '__pos_custom__', isActive: false, deletedAt: Not(IsNull()) }, withDeleted: true,
        }) ?? await em.save(CategoryEntity, { ...scope, name: '__pos_custom__', isActive: false, deletedAt });
        const snapshot = em.create(MenuItemEntity, {
          ...scope, id: item.itemId, categoryId: category.id, name, subcategory: '__pos_custom__',
          basePricePaise: item.unitPricePaise, gstRate: item.customGstRate, gstMode: 'exclusive',
          kitchenStation: 'main', isAvailable: false, onlineAvailable: false, deletedAt,
        });
        await em.insert(MenuItemEntity, snapshot);
        snapshots.push(snapshot);
        byId.set(snapshot.id, snapshot);
      }
      return snapshots;
    };
    return manager ? resolve(manager) : this.dataSource.transaction(resolve);
  }

  async createOrSyncOrder(actor: AuthenticatedUser, dto: CreateOrderDto, paymentMode: 'test' | 'live' = 'live', compact = false) {
    const clientOrderId = dto.clientOrderId || crypto.randomUUID();

    const identity = { tenantId: actor.tenantId, outletId: actor.outletId, clientOrderId };
    const replay = async (order: OrderEntity) => ({
      order,
      items: compact ? [] : await this.orderItemRepo.find({
        where: { tenantId: actor.tenantId, orderId: order.id },
      }),
      deduplicated: true,
    });
    if (dto.clientOrderId) {
      const existing = await this.orderRepo.findOne({ where: identity });
      if (existing) return replay(existing);
    }

    if (dto.orderType === 'dine_in' && !dto.tableId) {
      throw new BadRequestException('tableId is required for dine_in orders');
    }

    this.checkAdjustments(actor, dto);
    const menuItems = await this.resolveOrderMenu(actor, dto.items);
    const menuMap = new Map(menuItems.map((m) => [m.id, m]));

    const lineInputs = dto.items.map((input) => {
      const menu = menuMap.get(input.itemId);
      if (!menu) {
        throw new NotFoundException(`Menu item ${input.itemId} not found`);
      }
      return {
        menu,
        variantName: input.variantName ?? null,
        itemDiscountPaise: input.itemDiscountPaise || 0,
        unitPricePaise: input.unitPricePaise ?? menu.discountedPricePaise ?? menu.basePricePaise,
        quantity: input.quantity,
        notes: input.notes ?? null,
      };
    });

    const totals = calculateOrderTotals(
      lineInputs.map((l) => ({
        unitPricePaise: l.unitPricePaise,
        itemDiscountPaise: l.itemDiscountPaise,
        quantity: l.quantity,
        gstRate: l.menu.gstRate as GstRate,
        gstMode: l.menu.gstMode as GstMode,
      })),
      dto.discountType ?? 'none',
      dto.discountValue ?? 0,
      dto.serviceChargeRate ?? 0,
      dto.deliveryChargePaise ?? 0,
    );

    const saved = await this.dataSource.transaction(async (manager) => {
      let seatedGuests: number | undefined;
      if (dto.tableId) {
        const table = await manager.findOne(TableEntity, {
          where: { id: dto.tableId, tenantId: actor.tenantId, outletId: actor.outletId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!table) throw new NotFoundException('Table not found for this outlet');
        // A concurrent retry may have waited for the first request's table lock.
        if (dto.clientOrderId && table.activeOrderId) {
          const existing = await manager.findOne(OrderEntity, { where: identity });
          if (existing) return { existing };
        }
        seatedGuests = await checkWalkIn(manager,table,true);
        if (table.status !== 'free' || table.activeOrderId || table.mergedIntoTableId) {
          throw new BadRequestException('Table is already occupied; open its existing order');
        }
      }
      const orderNumber = ticketReference('ORD');
      const order = await manager.save(
        manager.create(OrderEntity, {
          tenantId: actor.tenantId,
          outletId: actor.outletId,
          clientOrderId,
          orderNumber,
          orderType: dto.orderType,
          paymentMode,
          tableId: dto.tableId ?? null,
          guestCount: seatedGuests,
          status: 'open',
          version: 1,
          staffUserId: actor.userId,
          lastEditedByUserId: actor.userId,
          lastEditedByName: this.actorName(actor),
          lastEditedAt: new Date(),
          deviceId: actor.deviceId ?? null,
          subtotalPaise: totals.subtotalPaise,
          discountType: dto.discountType ?? 'none',
          discountValue: dto.discountValue ?? 0,
          discountPaise: totals.discountPaise,
          customerName: dto.customerName?.trim() || null,
          customerPhone: dto.customerPhone || null,
          serviceChargeRate: dto.serviceChargeRate ?? 0,
          serviceChargePaise: totals.serviceChargePaise,
          deliveryChargePaise: dto.deliveryChargePaise ?? 0,
          gstPaise: totals.gstPaise,
          cgstPaise: totals.cgstPaise,
          sgstPaise: totals.sgstPaise,
          roundOffPaise: totals.roundOffPaise,
          totalPaise: totals.totalPaise,
        }),
      );

      const orderItems = await manager.save(
        lineInputs.map((l, idx) =>
          manager.create(OrderItemEntity, {
            tenantId: actor.tenantId,
            outletId: actor.outletId,
            orderId: order.id,
            itemId: l.menu.id,
            itemName: l.menu.name,
            variantName: l.variantName,
            kitchenStation: l.menu.kitchenStation || 'main',
            unitPricePaise: l.unitPricePaise,
            itemDiscountPaise: l.itemDiscountPaise,
            quantity: l.quantity,
            gstRate: l.menu.gstRate,
            gstMode: l.menu.gstMode,
            gstPaise: totals.lineBreakups[idx].gstPaise,
            totalPaise: totals.lineBreakups[idx].totalPaise,
            notes: l.notes,
            addedByUserId: actor.userId,
            addedByName: this.actorName(actor),
          }),
        ),
      );

      if (dto.tableId) {
        await manager.update(
          TableEntity,
          { id: dto.tableId, tenantId: actor.tenantId, outletId: actor.outletId },
          { status: 'running', activeOrderId: order.id },
        );
      }

      await this.logActivity(manager, {
        tenantId: actor.tenantId,
        outletId: actor.outletId,
        orderId: order.id,
        tableId: order.tableId,
        actor,
        action: 'order_opened',
        newValue: { itemCount: orderItems.length, totalPaise: order.totalPaise },
        summary: `${this.actorName(actor)} opened order ${order.orderNumber} with ${orderItems.length} item(s)`,
      });

      return { order, items: orderItems };
    }).catch(async (error) => {
      // For orders without a table, the unique client ID arbitrates concurrent inserts.
      if (dto.clientOrderId && error?.code === '23505') {
        const existing = await this.orderRepo.findOne({ where: identity });
        if (existing) return { existing };
      }
      throw error;
    });
    if ('existing' in saved && saved.existing) return replay(saved.existing);

    await this.auditLogService.record({
      tenantId: actor.tenantId,
      outletId: actor.outletId,
      userId: actor.userId,
      action: 'order.created',
      resource: 'order',
      resourceId: saved.order.id,
      metadata: { orderNumber: saved.order.orderNumber, totalPaise: saved.order.totalPaise },
    });

    await this.broadcastCollaborativeUpdate(actor.tenantId, saved.order.outletId, saved.order.id);
    return saved;
  }

  /**
   * Opens a free table or joins the existing shared active order on an occupied table.
   * Ensures every restaurant table has at most one active shared order.
   */
  async openOrJoinTableOrder(
    actor: AuthenticatedUser,
    tableId: string,
    dto: OpenTableOrderDto = {},
  ) {
    const res = await this.dataSource.transaction(async (manager) => {
      const table = await manager.findOne(TableEntity, {
        where: { id: tableId, tenantId: actor.tenantId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!table) throw new NotFoundException('Table not found');
      if (table.mergedIntoTableId) {
        throw new BadRequestException('Table is merged into another table');
      }

      let seatedGuests: number | undefined;
      let order: OrderEntity | null = null;
      if (table.activeOrderId) {
        order = await manager.findOne(OrderEntity, {
          where: { id: table.activeOrderId, tenantId: actor.tenantId },
          lock: { mode: 'pessimistic_write' },
        });
      }
      if (!order || order.status === 'settled' || order.status === 'void') {
        seatedGuests = await checkWalkIn(manager,table,true);
        order = await manager.findOne(OrderEntity, {
          where: {
            tenantId: actor.tenantId,
            outletId: table.outletId,
            tableId: table.id,
            orderType: 'dine_in',
            status: Not(In(['settled', 'void'])),
          },
          lock: { mode: 'pessimistic_write' },
        });
      }

      let created = false;
      if (!order) {
        created = true;
        const orderNumber = ticketReference('ORD');
        order = await manager.save(
          manager.create(OrderEntity, {
            tenantId: actor.tenantId,
            outletId: table.outletId,
            clientOrderId: crypto.randomUUID(),
            orderNumber,
            orderType: 'dine_in',
            paymentMode: 'live',
            tableId: table.id,
            status: 'open',
            version: 1,
            guestCount: Math.max(1, seatedGuests ?? dto.guestCount ?? 2),
            staffUserId: actor.userId,
            lastEditedByUserId: actor.userId,
            lastEditedByName: this.actorName(actor),
            lastEditedAt: new Date(),
            deviceId: actor.deviceId ?? null,
          }),
        );
        table.status = 'running';
        table.activeOrderId = order.id;
        await manager.save(TableEntity, table);
        await this.logActivity(manager, {
          tenantId: actor.tenantId,
          outletId: table.outletId,
          orderId: order.id,
          tableId: table.id,
          actor,
          action: 'order_opened',
          newValue: { tableCode: table.code, guestCount: order.guestCount },
          summary: `${this.actorName(actor)} opened Table ${table.code}`,
        });
      } else if (table.activeOrderId !== order.id || table.status === 'free') {
        table.status = order.status === 'billed' ? 'billed' : 'running';
        table.activeOrderId = order.id;
        await manager.save(TableEntity, table);
      }

      if (dto.items && dto.items.length > 0) {
        await this.appendItemsInTransaction(manager, actor, order, dto.items);
      }

      return { orderId: order.id, outletId: order.outletId, created };
    });

    const snapshot = await this.updatedRegister(actor.tenantId, res.outletId, res.orderId);
    return { ...snapshot, created: res.created };
  }

  private async appendItemsInTransaction(
    manager: EntityManager,
    actor: AuthenticatedUser,
    order: OrderEntity,
    inputs: AddOrderItemsDto['items'],
  ) {
    this.checkAdjustments(actor, { items: inputs });
    const [existingItems, menuItems] = await Promise.all([
      manager.find(OrderItemEntity, {
        where: { tenantId: actor.tenantId, orderId: order.id, isVoided: false },
        order: { createdAt: 'ASC' },
      }),
      this.resolveOrderMenu(actor, inputs, manager),
    ]);
    const menuMap = new Map(menuItems.map((m) => [m.id, m]));
    const sig = (itemId: string, variantName?: string | null, notes?: string | null) =>
      `${itemId}|${(variantName || '').trim()}|${(notes || '').trim()}`;

    const existingBySig = new Map<string, OrderItemEntity>();
    for (const it of existingItems) {
      const k = sig(it.itemId, it.variantName, it.notes);
      if (!existingBySig.has(k)) existingBySig.set(k, it);
    }

    for (const input of inputs) {
      const menu = menuMap.get(input.itemId);
      if (!menu) throw new NotFoundException(`Menu item ${input.itemId} not found`);
      const variantName = input.variantName?.trim() || null;
      const notes = input.notes?.trim() || null;
      const unitPricePaise = input.unitPricePaise ?? menu.discountedPricePaise ?? menu.basePricePaise;
      const key = sig(menu.id, variantName, notes);
      const existing = existingBySig.get(key);

      if (existing) {
        const prevQty = existing.quantity;
        existing.quantity += input.quantity;
        existing.itemDiscountPaise = (existing.itemDiscountPaise || 0) + (input.itemDiscountPaise || 0);
        existing.updatedByUserId = actor.userId;
        existing.updatedByName = this.actorName(actor);
        await manager.save(OrderItemEntity, existing);
        await this.logActivity(manager, {
          tenantId: actor.tenantId,
          outletId: order.outletId,
          orderId: order.id,
          tableId: order.tableId,
          actor,
          action: 'qty_updated',
          itemId: existing.itemId,
          itemName: existing.itemName,
          previousValue: { quantity: prevQty },
          newValue: { quantity: existing.quantity },
          summary: `${this.actorName(actor)} updated ${existing.itemName} qty ${prevQty} → ${existing.quantity}`,
        });
      } else {
        const created = await manager.save(
          OrderItemEntity,
          manager.create(OrderItemEntity, {
            tenantId: actor.tenantId,
            outletId: order.outletId,
            orderId: order.id,
            itemId: menu.id,
            itemName: menu.name,
            variantName,
            kitchenStation: menu.kitchenStation || 'main',
            unitPricePaise,
            quantity: input.quantity,
            itemDiscountPaise: input.itemDiscountPaise ?? 0,
            kotSentQty: 0,
            gstRate: menu.gstRate,
            gstMode: menu.gstMode,
            notes,
            addedByUserId: actor.userId,
            addedByName: this.actorName(actor),
          }),
        );
        existingBySig.set(key, created);
        await this.logActivity(manager, {
          tenantId: actor.tenantId,
          outletId: order.outletId,
          orderId: order.id,
          tableId: order.tableId,
          actor,
          action: 'item_added',
          itemId: created.itemId,
          itemName: created.itemName,
          newValue: { quantity: created.quantity, notes: created.notes, variantName: created.variantName },
          summary: `${this.actorName(actor)} added ${created.quantity}× ${created.itemName}`,
        });
      }
    }

    if (order.status === 'billed') {
      order.status = 'kot_sent';
      if (order.tableId) {
        await manager.update(
          TableEntity,
          { id: order.tableId, tenantId: actor.tenantId },
          { status: 'running' },
        );
      }
    }

    return this.recalculateOrderWithManager(manager, order, actor);
  }

  /**
   * Appends new items to an active shared order atomically.
   * Safe for concurrent multi-waiter additions without overwriting other waiters' lines.
   */
  async addItemsToOrder(
    actor: AuthenticatedUser,
    orderId: string,
    dto: AddOrderItemsDto,
  ) {
    const outletId = await this.dataSource.transaction(async (manager) => {
      const order = await manager.findOne(OrderEntity, {
        where: { id: orderId, tenantId: actor.tenantId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order) throw new NotFoundException('Order not found');
      if (order.status === 'settled' || order.status === 'void') {
        throw new BadRequestException('Cannot add items to a settled or voided order');
      }
      if (dto.guestCount !== undefined) {
        order.guestCount = Math.max(1, dto.guestCount);
      }
      await this.appendItemsInTransaction(manager, actor, order, dto.items);
      return order.outletId;
    });

    return this.updatedRegister(actor.tenantId, outletId, orderId);
  }

  async editOrderItem(
    actor: AuthenticatedUser,
    orderId: string,
    orderItemId: string,
    dto: EditOrderItemDto,
  ) {
    const { outletId, voidKot, orderNumber } = await this.dataSource.transaction(async (manager) => {
      let voidKot: KotEntity | undefined;
      const order = await manager.findOne(OrderEntity, {
        where: { id: orderId, tenantId: actor.tenantId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order) throw new NotFoundException('Order not found');
      if (order.status === 'settled' || order.status === 'void') {
        throw new BadRequestException('Cannot edit items on a settled or voided order');
      }
      if (dto.expectedVersion !== undefined && order.version !== dto.expectedVersion) {
        throw new ConflictException({
          message: 'Order was updated by another staff member. Refreshing latest items.',
          currentVersion: order.version,
        });
      }

      const item = await manager.findOne(OrderItemEntity, {
        where: { id: orderItemId, orderId: order.id, tenantId: actor.tenantId, isVoided: false },
      });
      if (!item) throw new NotFoundException('Order item not found');

      if (dto.quantity !== undefined && dto.quantity !== item.quantity) {
        if (dto.quantity < item.kotSentQty) {
          if (!actor.permissions.includes(PermissionKey.VOID_BILL)) {
            throw new ForbiddenException(
              'Items already sent to kitchen require Manager approval to reduce quantity',
            );
          }
          const cancelledDelta = item.kotSentQty - dto.quantity;
          voidKot = await this.kotService.saveVoidKot(
            manager, actor.tenantId, order.outletId, order.id,
            { ...item, quantity: cancelledDelta } as OrderItemEntity, order.paymentMode,
          );
          item.kotSentQty = dto.quantity;
        }
        const prevQty = item.quantity;
        item.quantity = dto.quantity;
        item.updatedByUserId = actor.userId;
        item.updatedByName = this.actorName(actor);
        await this.logActivity(manager, {
          tenantId: actor.tenantId,
          outletId: order.outletId,
          orderId: order.id,
          tableId: order.tableId,
          actor,
          action: 'qty_updated',
          itemId: item.itemId,
          itemName: item.itemName,
          previousValue: { quantity: prevQty },
          newValue: { quantity: item.quantity },
          summary: `${this.actorName(actor)} changed ${item.itemName} qty ${prevQty} → ${item.quantity}`,
        });
      }

      if (dto.notes !== undefined) {
        const nextNotes = dto.notes.trim() || null;
        if ((item.notes ?? null) !== nextNotes) {
          const prevNotes = item.notes;
          item.notes = nextNotes;
          item.updatedByUserId = actor.userId;
          item.updatedByName = this.actorName(actor);
          await this.logActivity(manager, {
            tenantId: actor.tenantId,
            outletId: order.outletId,
            orderId: order.id,
            tableId: order.tableId,
            actor,
            action: 'note_updated',
            itemId: item.itemId,
            itemName: item.itemName,
            previousValue: { notes: prevNotes },
            newValue: { notes: nextNotes },
            summary: `${this.actorName(actor)} updated note on ${item.itemName}`,
          });
        }
      }

      await manager.save(OrderItemEntity, item);
      await this.recalculateOrderWithManager(manager, order, actor);
      return { outletId: order.outletId, voidKot, orderNumber: order.orderNumber };
    });

    if (voidKot) await this.kotService.publishKot(voidKot, orderNumber, null);
    return this.updatedRegister(actor.tenantId, outletId, orderId);
  }

  async removeOrderItem(
    actor: AuthenticatedUser,
    orderId: string,
    orderItemId: string,
    expectedVersion?: number,
    reason?: string,
  ) {
    const { outletId, voidKot, orderNumber } = await this.dataSource.transaction(async (manager) => {
      let voidKot: KotEntity | undefined;
      const order = await manager.findOne(OrderEntity, {
        where: { id: orderId, tenantId: actor.tenantId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order) throw new NotFoundException('Order not found');
      if (order.status === 'settled' || order.status === 'void') {
        throw new BadRequestException('Cannot remove items from a settled or voided order');
      }
      if (expectedVersion !== undefined && order.version !== expectedVersion) {
        throw new ConflictException({
          message: 'Order was updated by another staff member. Refreshing latest items.',
          currentVersion: order.version,
        });
      }

      const item = await manager.findOne(OrderItemEntity, {
        where: { id: orderItemId, orderId: order.id, tenantId: actor.tenantId, isVoided: false },
      });
      if (!item) throw new NotFoundException('Order item not found');

      if (item.kotSentQty > 0) {
        if (!actor.permissions.includes(PermissionKey.VOID_BILL)) {
          throw new ForbiddenException(
            'Items already sent to kitchen require Manager approval to remove',
          );
        }
        item.isVoided = true;
        item.updatedByUserId = actor.userId;
        item.updatedByName = this.actorName(actor);
        await manager.save(OrderItemEntity, item);
        voidKot = await this.kotService.saveVoidKot(
          manager, actor.tenantId, order.outletId, order.id,
          { ...item, quantity: item.kotSentQty } as OrderItemEntity, order.paymentMode,
        );
      } else {
        await manager.remove(OrderItemEntity, item);
      }

      await this.logActivity(manager, {
        tenantId: actor.tenantId,
        outletId: order.outletId,
        orderId: order.id,
        tableId: order.tableId,
        actor,
        action: 'item_removed',
        itemId: item.itemId,
        itemName: item.itemName,
        previousValue: { quantity: item.quantity, notes: item.notes, kotSentQty: item.kotSentQty },
        newValue: { removed: true, reason: reason?.trim() || null },
        summary: `${this.actorName(actor)} removed ${item.quantity}× ${item.itemName}`,
      });

      await this.recalculateOrderWithManager(manager, order, actor);
      return { outletId: order.outletId, voidKot, orderNumber: order.orderNumber };
    });

    if (voidKot) await this.kotService.publishKot(voidKot, orderNumber, null);
    return this.updatedRegister(actor.tenantId, outletId, orderId);
  }

  /**
   * Synchronizes the full item list of an open/running order while preserving
   * already-sent `kotSentQty` on existing lines so subsequent `sendKot` calls
   * dispatch only newly added items or increased quantities to KDS.
   */
  async syncOrderItems(
    actor: AuthenticatedUser,
    orderId: string,
    dto: UpdateOrderItemsDto,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const order = await manager.findOne(OrderEntity, {
        where: { id: orderId, tenantId: actor.tenantId, outletId: actor.outletId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order) {
        throw new NotFoundException('Order not found');
      }
      if (order.status === 'settled' || order.status === 'void') {
        throw new BadRequestException('Cannot update items on a settled or voided order');
      }

      this.checkAdjustments(actor, dto);
      if (dto.discountType !== undefined) order.discountType = dto.discountType;
      if (dto.discountValue !== undefined) order.discountValue = dto.discountValue;
      if (dto.customerName !== undefined) order.customerName = dto.customerName?.trim() || null;
      if (dto.customerPhone !== undefined) order.customerPhone = dto.customerPhone || null;
      if (dto.serviceChargeRate !== undefined) order.serviceChargeRate = dto.serviceChargeRate;
      if (dto.deliveryChargePaise !== undefined) order.deliveryChargePaise = dto.deliveryChargePaise;
      const [existingItems, menuItems] = await Promise.all([
        manager.find(OrderItemEntity, {
          where: { tenantId: actor.tenantId, orderId: order.id },
          order: { id: 'ASC' },
        }),
        this.resolveOrderMenu(actor, dto.items, manager),
      ]);
      const menuMap = new Map(menuItems.map((m) => [m.id, m]));

      const lineSignature = (
        itemId: string,
        variantName?: string | null,
        notes?: string | null,
      ) => `${itemId}|${(variantName || '').trim()}|${(notes || '').trim()}`;

      // Aggregate incoming quantities by item signature
      const incomingBySig = new Map<
        string,
        {
          menu: MenuItemEntity;
          variantName: string | null;
          itemDiscountPaise: number;
          unitPricePaise: number;
          quantity: number;
          notes: string | null;
        }
      >();

      for (const input of dto.items) {
        const menu = menuMap.get(input.itemId);
        if (!menu) {
          throw new NotFoundException(`Menu item ${input.itemId} not found`);
        }
        const variantName = input.variantName ?? null;
        const notes = input.notes ?? null;
        const sig = lineSignature(menu.id, variantName, notes);
        const existingAgg = incomingBySig.get(sig);
        if (existingAgg) {
          existingAgg.quantity += input.quantity;
          existingAgg.itemDiscountPaise += input.itemDiscountPaise || 0;
        } else {
          incomingBySig.set(sig, {
            menu,
            variantName,
            itemDiscountPaise: input.itemDiscountPaise || 0,
            unitPricePaise: input.unitPricePaise ?? menu.discountedPricePaise ?? menu.basePricePaise,
            quantity: input.quantity,
            notes,
          });
        }
      }

      const existingBySig = new Map<string, OrderItemEntity>();
      for (const item of existingItems) {
        if (item.isVoided) continue;
        const sig = lineSignature(item.itemId, item.variantName, item.notes);
        if (!existingBySig.has(sig)) {
          existingBySig.set(sig, item);
        }
      }

      const itemsToPersist: OrderItemEntity[] = [];
      const activeLineMeta: Array<{
        unitPricePaise: number;
        quantity: number;
        itemDiscountPaise?: number;
        gstRate: GstRate;
        gstMode: GstMode;
        isVoided: boolean;
      }> = [];

      // Update existing lines and create newly added lines
      for (const [sig, inc] of incomingBySig.entries()) {
        const existing = existingBySig.get(sig);
        if (existing) {
          existingBySig.delete(sig);
          existing.quantity = Math.max(inc.quantity, existing.kotSentQty);
          existing.unitPricePaise = inc.unitPricePaise;
          existing.itemDiscountPaise = inc.itemDiscountPaise;
          const itemTotals = calculateOrderTotals(
            [
              {
                unitPricePaise: existing.unitPricePaise,
                itemDiscountPaise: existing.itemDiscountPaise,
                quantity: existing.quantity,
                gstRate: existing.gstRate as GstRate,
                gstMode: existing.gstMode as GstMode,
              },
            ],
            'none',
            0,
            0,
          );
          existing.gstPaise = itemTotals.lineBreakups[0].gstPaise;
          existing.totalPaise = itemTotals.lineBreakups[0].totalPaise;
          itemsToPersist.push(existing);
          activeLineMeta.push({
            unitPricePaise: existing.unitPricePaise,
            itemDiscountPaise: existing.itemDiscountPaise,
            quantity: existing.quantity,
            gstRate: existing.gstRate as GstRate,
            gstMode: existing.gstMode as GstMode,
            isVoided: false,
          });
        } else {
          const itemTotals = calculateOrderTotals(
            [
              {
                unitPricePaise: inc.unitPricePaise,
                itemDiscountPaise: inc.itemDiscountPaise,
                quantity: inc.quantity,
                gstRate: inc.menu.gstRate as GstRate,
                gstMode: inc.menu.gstMode as GstMode,
              },
            ],
            'none',
            0,
            0,
          );
          const created = manager.create(OrderItemEntity, {
            tenantId: actor.tenantId,
            outletId: actor.outletId,
            orderId: order.id,
            itemId: inc.menu.id,
            itemName: inc.menu.name,
            variantName: inc.variantName,
            kitchenStation: inc.menu.kitchenStation || 'main',
            unitPricePaise: inc.unitPricePaise,
            itemDiscountPaise: inc.itemDiscountPaise,
            quantity: inc.quantity,
            kotSentQty: 0,
            gstRate: inc.menu.gstRate,
            gstMode: inc.menu.gstMode,
            gstPaise: itemTotals.lineBreakups[0].gstPaise,
            totalPaise: itemTotals.lineBreakups[0].totalPaise,
            notes: inc.notes,
          });
          itemsToPersist.push(created);
          activeLineMeta.push({
            unitPricePaise: inc.unitPricePaise,
            itemDiscountPaise: inc.itemDiscountPaise,
            quantity: inc.quantity,
            gstRate: inc.menu.gstRate as GstRate,
            gstMode: inc.menu.gstMode as GstMode,
            isVoided: false,
          });
        }
      }

      // Preserve any previously sent KOT items that were still on the order
      for (const leftover of existingBySig.values()) {
        if (leftover.kotSentQty > 0) {
          itemsToPersist.push(leftover);
          activeLineMeta.push({
            unitPricePaise: leftover.unitPricePaise,
            itemDiscountPaise: leftover.itemDiscountPaise,
            quantity: leftover.quantity,
            gstRate: leftover.gstRate as GstRate,
            gstMode: leftover.gstMode as GstMode,
            isVoided: leftover.isVoided,
          });
        } else {
          await manager.remove(OrderItemEntity, leftover);
        }
      }

      const totals = calculateOrderTotals(
        activeLineMeta,
        order.discountType,
        order.discountValue,
        order.serviceChargeRate,
        order.deliveryChargePaise,
      );

      itemsToPersist.forEach((item, index) => {
        const line = totals.lineBreakups[index];
        if (line) Object.assign(item, line);
      });
      const savedItems = await manager.save(OrderItemEntity, itemsToPersist);
      order.subtotalPaise = totals.subtotalPaise;
      order.discountPaise = totals.discountPaise;
      order.serviceChargePaise = totals.serviceChargePaise;
      order.gstPaise = totals.gstPaise;
      order.cgstPaise = totals.cgstPaise;
      order.sgstPaise = totals.sgstPaise;
      order.roundOffPaise = totals.roundOffPaise;
      order.totalPaise = totals.totalPaise;
      order.version = (order.version || 1) + 1;
      order.lastEditedByUserId = actor.userId;
      order.lastEditedByName = this.actorName(actor);
      order.lastEditedAt = new Date();
      if (order.status === 'billed') {
        order.status = 'kot_sent';
      }
      resetUnsent(order,savedItems);
      const savedOrder = await manager.save(OrderEntity, order);

      await this.logActivity(manager, {
        tenantId: actor.tenantId,
        outletId: savedOrder.outletId,
        orderId: savedOrder.id,
        tableId: savedOrder.tableId,
        actor,
        action: 'item_added',
        newValue: { itemCount: savedItems.length, totalPaise: savedOrder.totalPaise },
        summary: `${this.actorName(actor)} synced ${savedItems.length} item line(s)`,
      });

      return { order: savedOrder, items: savedItems };
    }).then(async (res) => {
      await this.broadcastCollaborativeUpdate(actor.tenantId, res.order.outletId, res.order.id);
      return res;
    });
  }

  async sendKot(actor: AuthenticatedUser, orderId: string, printRequested = false, guest?: BillDetails) {
    const result = await this.dataSource.transaction(async (manager) => {
      const order = await manager.findOne(OrderEntity, {
        where: { id: orderId, tenantId: actor.tenantId, outletId: actor.outletId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order) throw new NotFoundException('Order not found');
      assertOrderTransition(order.status, 'kot_sent');
      if (guest?.customerName || guest?.customerPhone) {
        await applyBillDetails(manager, order, actor, { customerName: guest.customerName, customerPhone: guest.customerPhone });
        await manager.save(OrderEntity, order);
      }

      const items = await manager.find(OrderItemEntity, {
        where: { tenantId: actor.tenantId, orderId: order.id },
        order: { createdAt: 'ASC' }, lock: { mode: 'pessimistic_write' },
      });

      let tableName: string | null = null;
      if (order.tableId) {
        const table = await manager.findOne(TableEntity, {
          select: ['name'], where: { id: order.tableId, tenantId: actor.tenantId },
        });
        tableName = table?.name ?? null;
      }

      const kots = await this.kotService.saveOrderKots(
        manager, actor.tenantId, order.outletId, order.id, items, order.paymentMode,
      );
      if (!kots.length) return { order, kots, tableName };

      const sentSummary: string[] = [];
      const sentIds: string[] = [];
      for (const item of items) {
        const delta = item.quantity - item.kotSentQty;
        if (delta > 0 && !item.isVoided) {
          sentSummary.push(`${delta}× ${item.itemName}`);
          sentIds.push(item.id);
        }
      }

      // The order and its lines stay locked until the tickets and quantities commit together.
      if (sentIds.length) {
        await manager.update(OrderItemEntity,
          { tenantId: actor.tenantId, orderId: order.id, id: In(sentIds), isVoided: false },
          { kotSentQty: () => '"quantity"' });
      }
      order.status = 'kot_sent';
      order.version = (order.version || 1) + 1;
      order.lastEditedByUserId = actor.userId;
      order.lastEditedByName = this.actorName(actor);
      order.lastEditedAt = new Date();
      await manager.save(OrderEntity, order);

      if (kots.length > 0) {
        await this.logActivity(manager, {
          tenantId: actor.tenantId,
          outletId: order.outletId,
          orderId: order.id,
          tableId: order.tableId,
          actor,
          action: 'kot_sent',
          newValue: {
            kotIds: kots.map((k) => k.id),
            kotNumbers: kots.map((k) => k.kotNumber),
            items: sentSummary,
          },
          summary: `${this.actorName(actor)} sent KOT (${kots.map((k) => k.kotNumber).join(', ')}): ${sentSummary.join(', ')}`,
        });
      }

      return { order, kots, tableName };
    });

    const { order, kots, tableName } = result;
    const unprintedStations: string[] = [];
    for (const kot of kots) {
      const job = await this.kotService.publishKot(kot, order.orderNumber, tableName, printRequested);
      if (printRequested && !job.queued) unprintedStations.push(kot.kitchenStation);
    }
    if (kots.length) await this.broadcastCollaborativeUpdate(actor.tenantId, order.outletId, order.id);
    return { order, kots, ...(unprintedStations.length > 0 && { unprintedStations }) };
  }

  async applyDiscount(
    actor: AuthenticatedUser,
    orderId: string,
    dto: ApplyDiscountDto,
  ) {
    if (!actor.permissions.includes(PermissionKey.GIVE_DISCOUNT)) {
      throw new ForbiddenException('Missing give_discount permission');
    }

    const order = await this.findOrderOrThrow(actor.tenantId, orderId);
    const items = await this.orderItemRepo.find({
      where: { tenantId: actor.tenantId, orderId: order.id },
    });

    const totals = calculateOrderTotals(
      items.map((i) => ({
        unitPricePaise: i.unitPricePaise,
        itemDiscountPaise: i.itemDiscountPaise,
        quantity: i.quantity,
        gstRate: i.gstRate,
        gstMode: i.gstMode,
        isVoided: i.isVoided,
      })),
      dto.discountType,
      dto.discountValue,
      order.serviceChargeRate,
      order.deliveryChargePaise,
    );

    const prevDiscount = order.discountPaise;
    order.discountType = dto.discountType;
    order.discountValue = dto.discountValue;
    order.couponCode = dto.couponCode ?? null;
    order.subtotalPaise = totals.subtotalPaise;
    order.discountPaise = totals.discountPaise;
    order.serviceChargePaise = totals.serviceChargePaise;
    order.gstPaise = totals.gstPaise;
    order.cgstPaise = totals.cgstPaise;
    order.sgstPaise = totals.sgstPaise;
    order.roundOffPaise = totals.roundOffPaise;
    order.totalPaise = totals.totalPaise;
    order.version = (order.version || 1) + 1;
    order.lastEditedByUserId = actor.userId;
    order.lastEditedByName = this.actorName(actor);
    order.lastEditedAt = new Date();

    const saved = await this.orderRepo.save(order);
    await this.logActivity(this.dataSource.manager, {
      tenantId: actor.tenantId,
      outletId: saved.outletId,
      orderId: saved.id,
      tableId: saved.tableId,
      actor,
      action: 'discount_applied',
      previousValue: { discountPaise: prevDiscount },
      newValue: { discountPaise: saved.discountPaise, totalPaise: saved.totalPaise },
      summary: `${this.actorName(actor)} applied ${dto.discountType} discount (${dto.discountValue})`,
    });
    await this.broadcastCollaborativeUpdate(actor.tenantId, saved.outletId, saved.id);
    return saved;
  }

  async markBilled(actor: AuthenticatedUser, orderId: string) {
    const order = await this.findOrderOrThrow(actor.tenantId, orderId);
    assertOrderTransition(order.status, 'billed');
    order.status = 'billed';
    order.version = (order.version || 1) + 1;
    order.lastEditedByUserId = actor.userId;
    order.lastEditedByName = this.actorName(actor);
    order.lastEditedAt = new Date();
    await this.orderRepo.save(order);

    if (order.tableId) {
      await this.tableRepo.update(
        { id: order.tableId, tenantId: actor.tenantId },
        { status: 'billed' },
      );
    }
    await this.logActivity(this.dataSource.manager, {
      tenantId: actor.tenantId,
      outletId: order.outletId,
      orderId: order.id,
      tableId: order.tableId,
      actor,
      action: 'order_billed',
      newValue: { totalPaise: order.totalPaise },
      summary: `${this.actorName(actor)} generated final bill for ${order.orderNumber}`,
    });
    await this.broadcastCollaborativeUpdate(actor.tenantId, order.outletId, order.id);
    return order;
  }

  async requestOrderVoid(actor: AuthenticatedUser, orderId: string, reason: string) {
    const order = await this.findOrderOrThrow(actor.tenantId, orderId);
    if (order.status === 'settled' || order.status === 'void') {
      throw new BadRequestException(`Order is already ${order.status}`);
    }
    order.cancellationStatus = 'pending_approval';
    order.cancellationReason = reason.trim();
    order.cancellationRequestedByUserId = actor.userId;
    order.cancellationRequestedByName = this.actorName(actor);
    order.version = (order.version || 1) + 1;
    order.lastEditedByUserId = actor.userId;
    order.lastEditedByName = this.actorName(actor);
    order.lastEditedAt = new Date();
    const saved = await this.orderRepo.save(order);

    await this.logActivity(this.dataSource.manager, {
      tenantId: actor.tenantId,
      outletId: saved.outletId,
      orderId: saved.id,
      tableId: saved.tableId,
      actor,
      action: 'cancel_requested',
      newValue: { reason: saved.cancellationReason },
      summary: `${this.actorName(actor)} requested cancellation: ${saved.cancellationReason}`,
    });
    await this.broadcastCollaborativeUpdate(actor.tenantId, saved.outletId, saved.id);
    return saved;
  }

  async approveOrderVoid(actor: AuthenticatedUser, orderId: string) {
    const order = await this.findOrderOrThrow(actor.tenantId, orderId);
    order.cancellationStatus = 'approved';
    order.approvedByUserId = actor.userId;
    order.approvedByName = this.actorName(actor);
    order.approvedAt = new Date();
    const reason = order.cancellationReason || 'Approved by manager';
    await this.orderRepo.save(order);
    await this.logActivity(this.dataSource.manager, {
      tenantId: actor.tenantId,
      outletId: order.outletId,
      orderId: order.id,
      tableId: order.tableId,
      actor,
      action: 'cancel_approved',
      newValue: { reason },
      summary: `${this.actorName(actor)} approved cancellation for ${order.orderNumber}`,
    });
    return this.voidOrder(actor, orderId, reason);
  }

  async rejectOrderVoid(actor: AuthenticatedUser, orderId: string, reason?: string) {
    const order = await this.findOrderOrThrow(actor.tenantId, orderId);
    order.cancellationStatus = 'rejected';
    order.approvedByUserId = actor.userId;
    order.approvedByName = this.actorName(actor);
    order.approvedAt = new Date();
    order.version = (order.version || 1) + 1;
    const saved = await this.orderRepo.save(order);
    await this.logActivity(this.dataSource.manager, {
      tenantId: actor.tenantId,
      outletId: saved.outletId,
      orderId: saved.id,
      tableId: saved.tableId,
      actor,
      action: 'cancel_rejected',
      newValue: { reason: reason?.trim() || 'Rejected by manager' },
      summary: `${this.actorName(actor)} rejected cancellation request`,
    });
    await this.broadcastCollaborativeUpdate(actor.tenantId, saved.outletId, saved.id);
    return saved;
  }

  async closeEmptyOrder(actor:AuthenticatedUser, orderId:string) {
    const {tenantId,outletId}=actor;
    const closed=await this.dataSource.transaction(async manager=>{
      const order=await manager.findOne(OrderEntity,{
        where:{id:orderId,tenantId,outletId},lock:{mode:'pessimistic_write'},
      });
      if(!order) throw new NotFoundException('Order not found');
      if(!['open','kot_sent'].includes(order.status) || order.totalPaise!==0 || order.paidPaise!==0 ||
        order.cancellationStatus==='pending_approval')
        throw new ConflictException('Order has changed. Refresh before closing.');
      const [guard]=await manager.query(`SELECT
        EXISTS(SELECT 1 FROM order_items WHERE tenant_id=$1 AND order_id=$2 AND NOT is_voided)
        OR EXISTS(SELECT 1 FROM payments WHERE tenant_id=$1 AND order_id=$2)
        OR EXISTS(SELECT 1 FROM online_orders WHERE tenant_id=$1 AND order_id=$2) AS blocked`,[tenantId,orderId]);
      if(guard.blocked) throw new ConflictException('This order has items, payments or an online booking. Refresh and review it.');
      order.status='void';
      order.voidReason='Closed empty order';
      order.approvedByUserId=actor.userId;
      order.approvedByName=this.actorName(actor);
      order.approvedAt=new Date();
      order.version++;
      await manager.save(OrderEntity,order);
      if(order.tableId) await manager.update(TableEntity,
        {tenantId,outletId,activeOrderId:orderId},{status:'free',activeOrderId:null});
      await this.logActivity(manager,{tenantId,outletId,orderId,tableId:order.tableId,actor,
        action:'order_voided',newValue:{reason:order.voidReason},
        summary:this.actorName(actor)+' closed empty order '+order.orderNumber});
      return {id:orderId,status:order.status,tableId:order.tableId};
    });
    await this.broadcastCollaborativeUpdate(tenantId,outletId,orderId);
    return closed;
  }

  async voidOrder(actor: AuthenticatedUser, orderId: string, reason: string) {
    const order = await this.findOrderOrThrow(actor.tenantId, orderId);
    assertOrderTransition(order.status, 'void');

    const items = await this.orderItemRepo.find({
      where: { tenantId: actor.tenantId, orderId: order.id },
    });
    for (const item of items) {
      if (item.kotSentQty > 0 && !item.isVoided) {
        item.isVoided = true;
        await this.orderItemRepo.save(item);
        const ticket = await this.kotService.saveVoidKot(
          this.dataSource.manager, actor.tenantId, order.outletId, order.id,
          { ...item, quantity: item.kotSentQty }, order.paymentMode,
        );
        await this.kotService.publishKot(ticket, order.orderNumber, null);
      }
    }

    order.status = 'void';
    order.voidReason = reason;
    order.version = (order.version || 1) + 1;
    order.approvedByUserId = order.approvedByUserId ?? actor.userId;
    order.approvedByName = order.approvedByName ?? this.actorName(actor);
    order.approvedAt = order.approvedAt ?? new Date();
    await this.orderRepo.save(order);

    if (order.tableId) {
      await this.tableRepo.update(
        { id: order.tableId, tenantId: actor.tenantId },
        { status: 'free', activeOrderId: null },
      );
    }

    await this.logActivity(this.dataSource.manager, {
      tenantId: actor.tenantId,
      outletId: order.outletId,
      orderId: order.id,
      tableId: order.tableId,
      actor,
      action: 'order_voided',
      newValue: { reason },
      summary: `${this.actorName(actor)} voided order ${order.orderNumber} (${reason})`,
    });

    await this.auditLogService.record({
      tenantId: actor.tenantId,
      outletId: order.outletId,
      userId: actor.userId,
      action: 'order.voided',
      resource: 'order',
      resourceId: order.id,
      metadata: { reason },
    });

    await this.broadcastCollaborativeUpdate(actor.tenantId, order.outletId, order.id);
    return order;
  }

  async listOrderActivities(tenantId: string, orderId: string) {
    await this.findOrderOrThrow(tenantId, orderId);
    if (!this.orderActivityRepo) return [];
    return this.orderActivityRepo.find({
      where: { tenantId, orderId },
      order: { createdAt: 'DESC' },
      take: 100,
    });
  }

  async holdOrder(actor: AuthenticatedUser, orderId: string, isHeld: boolean) {
    const order = await this.findOrderOrThrow(actor.tenantId, orderId);
    order.isHeld = isHeld;
    return this.orderRepo.save(order);
  }

  async reprintBill(actor: AuthenticatedUser, orderId: string) {
    const result = await this.orderRepo.increment(
      { id: orderId, tenantId: actor.tenantId, outletId: actor.outletId }, 'reprintCount', 1,
    );
    if (!result.affected) throw new NotFoundException('Order not found');
    return { ok: true };
  }

  async splitBill(actor: AuthenticatedUser, orderId: string, dto: SplitBillDto) {
    const order = await this.findOrderOrThrow(actor.tenantId, orderId);
    if (dto.mode === 'by_person') {
      const shares = splitBillByPerson(order.totalPaise, dto.peopleCount ?? 2);
      return { mode: 'by_person', totalPaise: order.totalPaise, shares };
    }
    const items = await this.orderItemRepo.find({
      where: { tenantId: actor.tenantId, orderId: order.id },
    });
    const split = splitBillByItems(items, dto.orderItemIds ?? []);
    return { mode: 'by_item', ...split };
  }

  async mergeTables(actor: AuthenticatedUser, dto: MergeTablesDto) {
    if (dto.sourceTableId === dto.targetTableId) {
      throw new BadRequestException('Cannot merge a table into itself');
    }
    return this.dataSource.transaction(async (manager) => {
      const [source, target] = await Promise.all([
        manager.findOne(TableEntity, { where: { id: dto.sourceTableId, tenantId: actor.tenantId } }),
        manager.findOne(TableEntity, { where: { id: dto.targetTableId, tenantId: actor.tenantId } }),
      ]);
      if (!source || !target) throw new NotFoundException('Table not found');
      if (source.outletId !== target.outletId) {
        throw new BadRequestException('Cannot merge tables across different outlets');
      }
      await checkWalkIn(manager,source);
      await checkWalkIn(manager,target);
      if (source.status === 'billed' || target.status === 'billed') {
        throw new BadRequestException('Cannot merge already billed tables');
      }
      if (source.mergedIntoTableId) {
        throw new BadRequestException('Source table is already merged');
      }

      if (source.activeOrderId) {
        if (!target.activeOrderId) {
          await manager.update(
            OrderEntity,
            { id: source.activeOrderId, tenantId: actor.tenantId },
            { tableId: target.id },
          );
          target.activeOrderId = source.activeOrderId;
          target.status = 'running';
          await manager.save(target);
        } else {
          await manager.update(
            OrderItemEntity,
            { orderId: source.activeOrderId, tenantId: actor.tenantId },
            { orderId: target.activeOrderId },
          );
          await manager.update(
            KotEntity,
            { orderId: source.activeOrderId, tenantId: actor.tenantId },
            { orderId: target.activeOrderId },
          );
          await manager.update(
            OrderEntity,
            { id: source.activeOrderId, tenantId: actor.tenantId },
            { status: 'void', voidReason: `Merged into table ${target.code}` },
          );
          const targetOrd = await manager.findOne(OrderEntity, {
            where: { id: target.activeOrderId, tenantId: actor.tenantId },
          });
          if (targetOrd) {
            const mergedItems = await manager.find(OrderItemEntity, {
              where: { orderId: targetOrd.id, tenantId: actor.tenantId },
            });
            const totals = calculateOrderTotals(
              mergedItems.map((i) => ({
                unitPricePaise: i.unitPricePaise,
                itemDiscountPaise: i.itemDiscountPaise,
                quantity: i.quantity,
                gstRate: i.gstRate as GstRate,
                gstMode: i.gstMode as GstMode,
                isVoided: i.isVoided,
              })),
              targetOrd.discountType,
              targetOrd.discountValue,
              targetOrd.serviceChargeRate,
              targetOrd.deliveryChargePaise,
            );
            targetOrd.subtotalPaise = totals.subtotalPaise;
            targetOrd.discountPaise = totals.discountPaise;
            targetOrd.serviceChargePaise = totals.serviceChargePaise;
            targetOrd.gstPaise = totals.gstPaise;
            targetOrd.cgstPaise = totals.cgstPaise;
            targetOrd.sgstPaise = totals.sgstPaise;
            targetOrd.roundOffPaise = totals.roundOffPaise;
            targetOrd.totalPaise = totals.totalPaise;
            await manager.save(targetOrd);
          }
        }
        source.activeOrderId = null;
      }

      source.mergedIntoTableId = target.id;
      source.status = 'running';
      return manager.save(source);
    });
  }

  async transferItems(
    actor: AuthenticatedUser,
    sourceOrderId: string,
    dto: TransferItemsDto,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const sourceOrder = await manager.findOne(OrderEntity, {
        where: { id: sourceOrderId, tenantId: actor.tenantId },
      });
      if (!sourceOrder) throw new NotFoundException('Order not found');
      if (sourceOrder.status === 'settled' || sourceOrder.status === 'void') {
        throw new BadRequestException(`Cannot transfer items from a ${sourceOrder.status} order`);
      }

      const targetTable = await manager.findOne(TableEntity, {
        where: { id: dto.targetTableId, tenantId: actor.tenantId, outletId:actor.outletId }, lock:{mode:'pessimistic_write'},
      });
      if (!targetTable) throw new NotFoundException('Target table not found');
      if (targetTable.outletId !== sourceOrder.outletId) {
        throw new BadRequestException('Cannot transfer items across outlets');
      }
      if (targetTable.status === 'billed') {
        throw new BadRequestException('Cannot transfer items to an already billed table');
      }

      let targetOrder: OrderEntity | null = targetTable.activeOrderId
        ? await manager.findOne(OrderEntity, {
            where: { id: targetTable.activeOrderId, tenantId: actor.tenantId },
          })
        : null;

      if (!targetOrder) {
        await checkWalkIn(manager,targetTable);
        targetOrder = await manager.save(
          manager.create(OrderEntity, {
            tenantId: actor.tenantId,
            outletId: actor.outletId,
            clientOrderId: crypto.randomUUID(),
            orderNumber: ticketReference('ORD'),
            orderType: 'dine_in',
            tableId: targetTable.id,
            status: 'open',
            staffUserId: actor.userId,
          }),
        );
        targetTable.status = 'running';
        targetTable.activeOrderId = targetOrder.id;
        await manager.save(targetTable);
      }

      for (const itemId of dto.orderItemIds) {
        const upd = await manager.update(
          OrderItemEntity,
          { id: itemId, orderId: sourceOrder.id, tenantId: actor.tenantId },
          { orderId: targetOrder.id },
        );
        if (!upd.affected) {
          throw new BadRequestException(`Order item ${itemId} not found on source order`);
        }
      }

      // Recalculate totals on both source and target orders
      for (const ord of [sourceOrder, targetOrder]) {
        const ordItems = await manager.find(OrderItemEntity, {
          where: { orderId: ord.id, tenantId: actor.tenantId },
        });
        const totals = calculateOrderTotals(
          ordItems.map((i) => ({
            unitPricePaise: i.unitPricePaise,
            itemDiscountPaise: i.itemDiscountPaise,
            quantity: i.quantity,
            gstRate: i.gstRate as GstRate,
            gstMode: i.gstMode as GstMode,
            isVoided: i.isVoided,
          })),
          ord.discountType,
          ord.discountValue,
          ord.serviceChargeRate,
          ord.deliveryChargePaise,
        );
        ord.subtotalPaise = totals.subtotalPaise;
        ord.discountPaise = totals.discountPaise;
        ord.serviceChargePaise = totals.serviceChargePaise;
        ord.gstPaise = totals.gstPaise;
        ord.cgstPaise = totals.cgstPaise;
        ord.sgstPaise = totals.sgstPaise;
        ord.roundOffPaise = totals.roundOffPaise;
        ord.totalPaise = totals.totalPaise;

        if (ord.id === sourceOrder.id && ordItems.length === 0) {
          ord.status = 'void';
          ord.voidReason = 'All items transferred';
          await manager.update(
            KotEntity,
            { orderId: sourceOrder.id, tenantId: actor.tenantId },
            { orderId: targetOrder.id },
          );
          if (sourceOrder.tableId) {
            await manager.update(
              TableEntity,
              { id: sourceOrder.tableId, tenantId: actor.tenantId },
              { status: 'free', activeOrderId: null },
            );
          }
        }
        await manager.save(ord);

        const activeOrdItems = ordItems.filter((i) => !i.isVoided && i.quantity > 0);
        for (let idx = 0; idx < activeOrdItems.length; idx++) {
          const brk = totals.lineBreakups[idx];
          if (brk) {
            await manager.update(
              OrderItemEntity,
              { id: activeOrdItems[idx].id, tenantId: actor.tenantId },
              { gstPaise: brk.gstPaise, totalPaise: brk.totalPaise },
            );
          }
        }
      }

      return { sourceOrderId: sourceOrder.id, targetOrderId: targetOrder.id };
    });
  }

  async orderStatus(user: AuthenticatedUser, id: string) {
    const bill = await this.orderRepo.findOne({
      where: { id, tenantId: user.tenantId, outletId: user.outletId },
      select: { id: true, totalPaise: true, paidPaise: true, status: true },
    });
    if (!bill) throw new NotFoundException('Bill not found');
    return bill;
  }

  async listOrders(
    tenantId: string,
    outletId: string,
    options?: { limit?: number; includeItems?: boolean; orderId?: string; dashboard?: boolean; history?: boolean; report?: boolean; from?: string; to?: string; offset?: number; customers?: boolean },
  ) {
    const take = Math.min(Math.max(options?.limit ?? 100, 1), 500);
    const orders = await this.orderRepo.find({
      where: { tenantId, outletId, ...(options?.orderId && { id: options.orderId }),
        ...(options?.from && options.to && { createdAt: Between(new Date(options.from), new Date(options.to)) }) },
      select: options?.dashboard ? {
        id: true, orderNumber: true, orderType: true, status: true, totalPaise: true, paidPaise: true, createdAt: true,
      } : options?.report ? [
        'id', 'orderNumber', 'orderType', 'status', 'paymentMode', 'subtotalPaise', 'discountPaise',
        'gstPaise', 'cgstPaise', 'sgstPaise', 'totalPaise', 'paidPaise', 'createdAt',
      ] : options?.history ? [
        'id', 'orderNumber', 'orderType', 'status', 'paymentMode', 'subtotalPaise', 'discountPaise',
        'serviceChargePaise', 'gstPaise', 'cgstPaise', 'sgstPaise', 'roundOffPaise',
        'totalPaise', 'paidPaise', 'createdAt', 'reprintCount', 'customerName', 'customerPhone',
      ] : [...billFields, 'reprintCount'],
      order: { createdAt: 'DESC', id: 'DESC' },
      take, skip: options?.offset,
    });

    if(options?.history || options?.dashboard){
      const active=orders.filter(o=>['open','kot_sent'].includes(o.status));
      if(active.length){
        const counts:{id:string;sent:boolean;empty:boolean;tableCode:string|null}[]=await this.dataSource.query(`
          SELECT o.id,t.code AS "tableCode",
            EXISTS(SELECT 1 FROM order_items i WHERE i.order_id=o.id AND NOT i.is_voided AND i.kot_sent_qty>0 AND i.quantity>0) AS sent,
            (o.total_paise=0 AND o.paid_paise=0 AND o.cancellation_status<>'pending_approval'
              AND NOT EXISTS(SELECT 1 FROM order_items i WHERE i.order_id=o.id AND NOT i.is_voided)
              AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.order_id=o.id)
              AND NOT EXISTS(SELECT 1 FROM online_orders x WHERE x.order_id=o.id)) AS empty
          FROM orders o LEFT JOIN tables t ON t.id=o.table_id AND t.tenant_id=o.tenant_id AND t.outlet_id=o.outlet_id
          WHERE o.tenant_id=$1 AND o.outlet_id=$2 AND o.id=ANY($3::uuid[]) AND o.status IN ('open','kot_sent')`,
          [tenantId,outletId,active.map(o=>o.id)]);
        const byId=new Map(counts.map(c=>[c.id,c]));
        for(const order of active){
          const count=byId.get(order.id);
          if(!count) continue;
          if(!count.sent && order.status==='kot_sent') order.status='open';
          if(options.history) Object.assign(order,{emptyOrder:count.empty,tableCode:count.tableCode});
        }
      }
    }

    if (options?.history) {
      const candidates = orders.filter(o => o.orderType === 'takeout' && o.orderNumber.startsWith('ONL-'));
      if (candidates.length) {
        const pickups: {order_id: string}[] = await this.dataSource.query(
          `SELECT order_id FROM online_orders WHERE tenant_id=$1 AND outlet_id=$2 AND order_id=ANY($3::uuid[]) AND order_type='pickup'`,
          [tenantId, outletId, candidates.map(o => o.id)],
        );
        const ids = new Set(pickups.map(o => o.order_id));
        for (const order of candidates) if (ids.has(order.id)) Object.assign(order, {isPickup:true});
      }
    }

    if (options?.report && options.customers && orders.length) {
      const names: { order_id: string; customer_name: string }[] = await this.dataSource.query(
        'SELECT order_id, customer_name FROM online_orders WHERE tenant_id=$1 AND outlet_id=$2 AND order_id=ANY($3::uuid[])',
        [tenantId, outletId, orders.map(order => order.id)],
      );
      const byId = new Map(names.map(row => [row.order_id, row.customer_name]));
      for (const order of orders) {
        if (byId.has(order.id)) Object.assign(order, { customerName: byId.get(order.id) });
      }
    }

    if (!options?.includeItems || orders.length === 0) {
      return orders;
    }

    const orderIds = orders.map((o) => o.id);
    const summary = ['itemName', 'quantity', 'unitPricePaise', 'totalPaise'] as const;
    const fields = options.dashboard ? summary : options.report ? [...summary, 'itemId', 'gstRate'] as const : itemFields;
    const items = await this.orderItemRepo.find({
      select: ['orderId', ...fields],
      where: { tenantId, orderId: In(orderIds), isVoided: false },
      order: { createdAt: 'ASC' },
    });

    const itemsByOrder = new Map<string, OrderItemEntity[]>();
    for (const item of items) {
      const list = itemsByOrder.get(item.orderId) ?? [];
      list.push(item);
      itemsByOrder.set(item.orderId, list);
    }

    return orders.map((o) => ({
      ...o,
      items: (itemsByOrder.get(o.id) ?? []).map(item => pick(item, fields)),
    }));
  }

  async listOrderItems(tenantId: string, orderId: string) {
    await this.findOrderOrThrow(tenantId, orderId);
    return this.orderItemRepo.find({
      select: [...itemFields],
      where: { tenantId, orderId },
      order: { createdAt: 'ASC' },
    });
  }

  private async findOrderOrThrow(tenantId: string, orderId: string): Promise<OrderEntity> {
    const order = await this.orderRepo.findOne({ where: { id: orderId, tenantId } });
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }
}
