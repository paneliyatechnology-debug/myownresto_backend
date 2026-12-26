import { ticketReference } from '../../common/ticket-reference';
import { StaffAlerts } from '../auth/staff-alerts';
import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { AuthenticatedUser } from '../auth/decorators/auth.decorators';
import { OrderItemEntity } from '../orders/entities/order-item.entity';
import { OrdersGateway } from '../realtime/orders.gateway';
import { KotEntity, KotLineItem, KotStatus } from './entities/kot.entity';
import { KdsGateway } from './kds.gateway';
import { OrderEntity } from '../orders/entities/order.entity';
import { TableEntity } from '../orders/entities/table.entity';
import { PrinterService } from './printer.service';

@Injectable()
export class KotService {
  constructor(
    @InjectRepository(KotEntity)
    private readonly kotRepo: Repository<KotEntity>,
    private readonly printerService: PrinterService,
    private readonly kdsGateway: KdsGateway,
    @Optional() private readonly ordersGateway?: OrdersGateway,
    @Optional() private readonly alerts?: StaffAlerts,
  ) {}

  /** Saves station-routed tickets inside the caller's transaction; no events are emitted here. */
  async persistVerifiedOrderKots(manager: EntityManager, tenantId: string, outletId: string, orderId: string, orderNumber: string, items: OrderItemEntity[]): Promise<KotEntity[]> {
    const groups = new Map<string, KotLineItem[]>();
    for (const item of items) {
      if (item.isVoided || item.quantity <= item.kotSentQty) continue;
      const station = item.kitchenStation || 'main';
      const lines = groups.get(station) || [];
      lines.push({ orderItemId: item.id, itemName: item.itemName, variantName: item.variantName, quantity: item.quantity - item.kotSentQty, notes: item.notes, isVoid: false, struckOff: false });
      groups.set(station, lines);
    }
    const result: KotEntity[] = [];
    for (const [station, lines] of groups) {
      result.push(await manager.save(KotEntity, manager.create(KotEntity, { tenantId, outletId, orderId, paymentMode: 'test', kotNumber: `KOT-${orderNumber}-${station.slice(0, 3).toUpperCase()}`.slice(0, 32), kitchenStation: station, status: 'preparing', isVoidKot: false, items: lines })));
    }
    for (const item of items) if (!item.isVoided && item.quantity > item.kotSentQty) { item.kotSentQty = item.quantity; await manager.save(OrderItemEntity, item); }
    return result;
  }

  /**
   * Persist tickets through the manager holding the order lock. Publish only after commit.
   */
  async saveOrderKots(
    manager: EntityManager,
    tenantId: string,
    outletId: string,
    orderId: string,
    items: OrderItemEntity[],
    paymentMode: 'test' | 'live' = 'live',
  ): Promise<KotEntity[]> {
    const byStation = new Map<string, KotLineItem[]>();

    for (const item of items) {
      const deltaQty = item.quantity - item.kotSentQty;
      if (deltaQty <= 0 || item.isVoided) continue;

      const station = item.kitchenStation || 'main';
      const list = byStation.get(station) ?? [];
      list.push({
        orderItemId: item.id,
        itemName: item.itemName,
        variantName: item.variantName,
        quantity: deltaQty,
        notes: item.notes,
        isVoid: false,
        struckOff: false,
      });
      byStation.set(station, list);
    }

    const repo = manager.getRepository(KotEntity);
    const created: KotEntity[] = [];
    for (const [station, stationItems] of byStation.entries()) {
      const kotNumber = `${ticketReference('KOT')}-${station.slice(0, 3).toUpperCase()}`;
      const kot = await repo.save(
        repo.create({
          tenantId,
          outletId,
          paymentMode,
          orderId,
          kotNumber,
          kitchenStation: station,
          status: 'preparing',
          isVoidKot: false,
          items: stationItems,
        }),
      );
      created.push(kot);
    }

    return created;
  }

  async publishKot(kot: KotEntity, orderNumber: string, tableName: string | null, printRequested = false) {
    this.kdsGateway.emitKotEvent('kot.created', kot);
    try {
      // A POS send and a station's automatic route share one submission after commit.
      return await this.printerService.printKot(kot, orderNumber, tableName, !printRequested);
    } catch (error) {
      Logger.error(`Printing failed for committed ticket ${kot.id}. Reprint from KDS.`, error, 'KotService');
      return { queued: false };
    }
  }

  async saveVoidKot(
    manager: EntityManager,
    tenantId: string,
    outletId: string,
    orderId: string,
    item: OrderItemEntity,
    paymentMode: 'test' | 'live',
  ): Promise<KotEntity> {
    const repo = manager.getRepository(KotEntity);
    return repo.save(
      repo.create({
        paymentMode,
        tenantId,
        outletId,
        orderId,
        kotNumber: ticketReference('VOID'),
        kitchenStation: item.kitchenStation || 'main',
        status: 'preparing',
        isVoidKot: true,
        items: [
          {
            orderItemId: item.id,
            itemName: item.itemName,
            variantName: item.variantName,
            quantity: item.quantity,
            notes: item.notes,
            isVoid: true,
          },
        ],
      }),
    );

  }

  async listKots(tenantId: string, outletId: string, from?: string, to?: string) {
    const query = this.kotRepo.createQueryBuilder('kot')
      .leftJoin('orders', 'ord', 'ord.id = kot.order_id AND ord.tenant_id = kot.tenant_id AND ord.outlet_id = kot.outlet_id')
      .leftJoin('tables', 'tbl', 'tbl.id = ord.table_id AND tbl.tenant_id = kot.tenant_id AND tbl.outlet_id = kot.outlet_id')
      .select([
        'kot.id AS "id"', 'kot.kot_number AS "kotNumber"', 'kot.payment_mode AS "paymentMode"',
        'kot.kitchen_station AS "kitchenStation"', 'kot.status AS "status"',
        'kot.is_void_kot AS "isVoidKot"', `CASE WHEN kot.is_void_kot OR kot.status='served' THEN kot.items ELSE
          COALESCE((SELECT jsonb_agg(line) FROM jsonb_array_elements(kot.items) line
            WHERE NOT EXISTS (SELECT 1 FROM order_items oi WHERE oi.tenant_id=kot.tenant_id
              AND oi.order_id=kot.order_id AND oi.id::text=(line->>'orderItemId') AND oi.is_voided)),
            '[]'::jsonb) END AS "items"`,
        'kot.created_at AS "createdAt"', 'ord.order_number AS "orderNumber"',
        'ord.order_type AS "orderType"',
        `EXISTS (SELECT 1 FROM online_orders oo WHERE oo.tenant_id=kot.tenant_id AND oo.outlet_id=kot.outlet_id AND oo.order_id=kot.order_id AND oo.order_type='pickup') AS "isPickup"`, 'tbl.code AS "tableCode"', 'tbl.name AS "tableName"',
      ])
      .where('kot.tenant_id = :tenantId AND kot.outlet_id = :outletId', { tenantId, outletId });
    if (from && !Number.isNaN(Date.parse(from))) query.andWhere('kot.created_at >= :from', { from });
    if (to && !Number.isNaN(Date.parse(to))) query.andWhere('kot.created_at < :to', { to });
    const tickets = await query.orderBy('kot.created_at', 'DESC').getRawMany();
    return tickets.filter(ticket => ticket.items?.length);
  }

  async waiterTicket(actor: AuthenticatedUser, id: string, manager = this.kotRepo.manager) {
    if (actor.roleName !== 'waiter' || !actor.features?.includes('pos') ||
        !actor.permissions.includes('create_order')) {
      throw new NotFoundException('Ticket unavailable');
    }
    // The table opener and the sender can differ, even on the same bill.
    const [ticket] = await manager.query(`
      SELECT k.id, k.kot_number AS "kotNumber", k.status, k.kitchen_station AS "kitchenStation",
        o.order_number AS "orderNumber", o.order_type AS "orderType",
        t.code AS "tableCode", t.name AS "tableName",
        (SELECT jsonb_agg(line) FROM jsonb_array_elements(k.items) line
          JOIN order_items i ON i.id::text=line->>'orderItemId' AND i.order_id=k.order_id
          AND i.tenant_id=k.tenant_id AND NOT i.is_voided AND i.quantity>0) AS items
      FROM kots k
      JOIN orders o ON o.id=k.order_id AND o.tenant_id=k.tenant_id AND o.outlet_id=k.outlet_id
      LEFT JOIN tables t ON t.id=o.table_id AND t.tenant_id=k.tenant_id AND t.outlet_id=k.outlet_id
      WHERE k.tenant_id=$1 AND k.outlet_id=$2 AND k.id=$3 AND NOT k.is_void_kot AND o.status<>'void'
        AND $4::uuid=(SELECT a.actor_user_id FROM order_activities a
          WHERE a.tenant_id=k.tenant_id AND a.outlet_id=k.outlet_id AND a.order_id=k.order_id
          AND a.action='kot_sent' AND a.actor_role='waiter' AND a.new_value->'kotIds' ? k.id::text
          ORDER BY a.created_at DESC LIMIT 1)
    `, [actor.tenantId, actor.outletId, id, actor.userId]);
    if (!ticket?.items?.length) throw new NotFoundException('Ticket unavailable');
    return ticket;
  }

  async updateStatus(actor: AuthenticatedUser, kotId: string, status: KotStatus, ownTicket = false) {
    const { saved, changed } = await this.kotRepo.manager.transaction(async manager => {
      const kot = await manager.findOne(KotEntity, {
        lock: { mode: 'pessimistic_write' },
        where: { id: kotId, tenantId: actor.tenantId, outletId: actor.outletId },
      });
      if (!kot) throw new NotFoundException('KOT not found');
      if (ownTicket) {
        if (status !== 'served') throw new BadRequestException('Only service is allowed');
        await this.waiterTicket(actor, kotId, manager);
      }
      if (!['preparing', 'ready', 'served'].includes(status) ||
          (status === 'served' && kot.status !== 'ready' && kot.status !== 'served') ||
          (kot.status === 'served' && status !== 'served')) {
        throw new BadRequestException('Mark the ticket ready before serving, or recall a served ticket first.');
      }
      if (kot.status === status) return { saved: kot, changed: false };
      kot.status = status;
      const ticket = await manager.save(KotEntity, kot);
      if (status === 'served' && kot.paymentMode === 'test') {
        const scope = [kot.orderId, kot.tenantId, kot.outletId];
        const [online] = await manager.query(`SELECT id FROM online_orders WHERE order_id=$1 AND tenant_id=$2 AND outlet_id=$3
          AND payment_mode='test' AND payment_status='confirmed' AND payment_deadline IS NULL
          AND payment_method='online_gateway' AND online_status IN ('accepted','preparing','ready') FOR UPDATE`,scope);
        if (online) {
          const settled = await manager.query(`UPDATE orders SET status='settled',updated_at=now()
            WHERE id=$1 AND tenant_id=$2 AND outlet_id=$3 AND payment_mode='test'
            AND status NOT IN ('settled','void') AND paid_paise=total_paise AND total_paise>0
            AND NOT EXISTS(SELECT 1 FROM kots WHERE order_id=$1 AND NOT is_void_kot AND status<>'served')
            RETURNING id`,scope);
          if (settled[0].length) {
            await manager.query("UPDATE online_orders SET online_status='completed',updated_at=now() WHERE id=$1",[online.id]);
            await manager.query("UPDATE tables SET active_order_id=NULL,status='free' WHERE active_order_id=$1 AND tenant_id=$2 AND outlet_id=$3",scope);
          }
        }
      }
      return { saved: ticket, changed: true };
    });
    if (!changed) return saved;
    if (!ownTicket) this.alerts?.ticketChanged(saved);
    this.kdsGateway.emitKotEvent('kot.updated', saved);
    this.ordersGateway?.emitKotUpdated(saved.tenantId, saved.outletId, { orderId: saved.orderId });
    return saved;
  }

  async strikeOffItem(actor: AuthenticatedUser, kotId: string, orderItemId: string) {
    const kot = await this.kotRepo.findOne({
      where: { id: kotId, tenantId: actor.tenantId, outletId: actor.outletId },
    });
    if (!kot) throw new NotFoundException('KOT not found');
    if (!kot.items.some(it => it.orderItemId === orderItemId)) throw new NotFoundException('KOT item not found');
    kot.items = kot.items.map((it) =>
      it.orderItemId === orderItemId ? { ...it, struckOff: !it.struckOff } : it,
    );
    const saved = await this.kotRepo.save(kot);
    this.kdsGateway.emitKotEvent('kot.updated', saved);
    this.ordersGateway?.emitKotUpdated(saved.tenantId, saved.outletId, { orderId: saved.orderId });
    return saved;
  }

  async recallKot(actor: AuthenticatedUser, kotId: string) {
    const kot = await this.kotRepo.findOne({
      where: { id: kotId, tenantId: actor.tenantId, outletId: actor.outletId },
    });
    if (!kot) throw new NotFoundException('KOT not found');
    kot.status = 'preparing';
    const saved = await this.kotRepo.save(kot);
    this.alerts?.ticketChanged(saved);
    this.kdsGateway.emitKotEvent('kot.recalled', saved);
    this.ordersGateway?.emitKotUpdated(saved.tenantId, saved.outletId, { orderId: saved.orderId });
    return saved;
  }

  async reprintKot(actor: AuthenticatedUser, kotId: string, mode: 'queue' | 'confirmed') {
    const where = { id: kotId, tenantId: actor.tenantId, outletId: actor.outletId };
    if (mode === 'queue') {
      const kot = await this.kotRepo.findOne({ where });
      if (!kot) throw new NotFoundException('KOT not found');
      const scope = { tenantId: actor.tenantId, outletId: actor.outletId };
      const order = await this.kotRepo.manager.findOne(OrderEntity, {
        where: { ...scope, id: kot.orderId }, select: ['orderNumber', 'tableId'],
      });
      if (!order) throw new NotFoundException('Order not found');
      const table = order.tableId && await this.kotRepo.manager.findOne(TableEntity, {
        where: { ...scope, id: order.tableId }, select: ['name'],
      });
      await this.printerService.printKot(kot, order.orderNumber, table ? table.name : null);
    }
    const result = await this.kotRepo.increment(where, 'reprintCount', 1);
    if (!result.affected) throw new NotFoundException('KOT not found');
    return { queued: mode === 'queue' };
  }
}
