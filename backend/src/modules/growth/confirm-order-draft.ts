import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { AuthenticatedUser } from '../auth/decorators/auth.decorators';
import { PermissionKey } from '../auth/constants/permissions.constant';
import type { OrderEntity } from '../orders/entities/order.entity';
import type { OrdersService } from '../orders/orders.service';
import type { AiLogEntity } from './growth.module';

export type ConfirmOrderDraftInput = {
  clientOrderId?: string;
  outletId?: string;
  tableId?: string;
  expectedOrderId?: string | null;
  items?: Array<{ itemId?: string; quantity?: number }>;
  conversationId?: string;
  messageId?: string;
};

export type ConfirmedKotSummary = {
  id: string;
  kotNumber: string;
  kitchenStation: string;
  status: string;
};

export type ConfirmOrderDraftResult = {
  order: {
    id: string;
    orderNumber: string;
    status: string;
    totalPaise: number;
    tableId: string | null;
  };
  table: {
    id: string;
    code: string;
    name: string;
  };
  kots: ConfirmedKotSummary[];
  mode: 'created' | 'appended';
  deduplicated: boolean;
  unprintedStations?: string[];
  answer: string;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLIENT_ID_RE = /^[a-zA-Z0-9:_-]{8,64}$/;
const inFlight = new Map<string, Promise<ConfirmOrderDraftResult>>();

function summaryText(
  mode: 'created' | 'appended',
  orderNumber: string,
  tableCode: string,
  kots: ConfirmedKotSummary[],
): string {
  const kotList = kots.map((k) => k.kotNumber).join(', ');
  const prefix =
    mode === 'appended'
      ? `Items added to ${orderNumber} for Table ${tableCode}`
      : `Order ${orderNumber} created for Table ${tableCode}`;
  return kotList ? `${prefix} and sent to kitchen (${kotList}).` : `${prefix}.`;
}

export async function confirmOrderDraft(
  deps: {
    orderRepo: Repository<OrderEntity>;
    aiLogRepo: Repository<AiLogEntity>;
    ordersService: Pick<OrdersService, 'createOrSyncOrder' | 'openOrJoinTableOrder' | 'sendKot'>;
  },
  actor: AuthenticatedUser,
  body: ConfirmOrderDraftInput,
): Promise<ConfirmOrderDraftResult> {
  if (
    !actor.features?.includes('pos') ||
    !actor.permissions.includes(PermissionKey.CREATE_ORDER)
  ) {
    throw new ForbiddenException('POS order permission required.');
  }

  if (body?.outletId && body.outletId !== actor.outletId) {
    throw new ForbiddenException('Outlet changed. Reopen AI in the current outlet before confirming.');
  }

  const clientOrderId = typeof body?.clientOrderId === 'string' ? body.clientOrderId.trim() : '';
  if (!CLIENT_ID_RE.test(clientOrderId)) {
    throw new BadRequestException('Invalid order confirmation reference.');
  }

  const tableId = typeof body?.tableId === 'string' ? body.tableId.trim() : '';
  if (!UUID_RE.test(tableId)) {
    throw new BadRequestException('Select a valid table.');
  }

  const expectedOrderId =
    body?.expectedOrderId === undefined || body?.expectedOrderId === null
      ? null
      : typeof body.expectedOrderId === 'string'
        ? body.expectedOrderId.trim()
        : '';
  if (expectedOrderId !== null && !UUID_RE.test(expectedOrderId)) {
    throw new BadRequestException('Invalid running order reference.');
  }

  if (!Array.isArray(body?.items) || body.items.length < 1 || body.items.length > 20) {
    throw new BadRequestException('Include 1 to 20 menu items in the draft.');
  }

  const merged = new Map<string, number>();
  for (const line of body.items) {
    const itemId = typeof line?.itemId === 'string' ? line.itemId.trim() : '';
    const quantity = line?.quantity;
    if (!UUID_RE.test(itemId)) {
      throw new BadRequestException('Invalid menu item reference.');
    }
    if (!Number.isInteger(quantity) || (quantity as number) < 1 || (quantity as number) > 99) {
      throw new BadRequestException('Item quantities must be whole numbers between 1 and 99.');
    }
    const nextQty = (merged.get(itemId) ?? 0) + (quantity as number);
    if (nextQty > 99) {
      throw new BadRequestException('Keep each item quantity at 99 or less.');
    }
    merged.set(itemId, nextQty);
  }
  const items = [...merged.entries()].map(([itemId, quantity]) => ({ itemId, quantity }));

  const lockKey = `${actor.tenantId}:${actor.outletId}:${clientOrderId}`;
  const active = inFlight.get(lockKey);
  if (active) {
    const res = await active;
    return { ...res, deduplicated: true };
  }

  const run = async (): Promise<ConfirmOrderDraftResult> => {
    const { orderRepo, aiLogRepo, ordersService } = deps;
    const scope = [actor.tenantId, actor.outletId];
    const scopedClientOrderId = `ai:${clientOrderId}`;

    const loadTable = async (id: string) => {
      const [tbl] = await orderRepo.query(
        `SELECT id, code, name, status, active_order_id, merged_into_table_id
         FROM tables WHERE tenant_id=$1 AND outlet_id=$2 AND id=$3 LIMIT 1`,
        [...scope, id],
      );
      return tbl as
        | {
            id: string;
            code: string;
            name: string;
            status: string;
            active_order_id: string | null;
            merged_into_table_id: string | null;
          }
        | undefined;
    };

    const loadKots = async (orderId: string, onlyIds?: string[]): Promise<ConfirmedKotSummary[]> => {
      if (onlyIds && onlyIds.length > 0) {
        const list = await orderRepo.query(
          `SELECT id, kot_number AS "kotNumber", kitchen_station AS "kitchenStation", status
           FROM kots WHERE tenant_id=$1 AND outlet_id=$2 AND order_id=$3
             AND NOT is_void_kot AND id = ANY($4::uuid[])
           ORDER BY created_at ASC`,
          [...scope, orderId, onlyIds],
        );
        return list as ConfirmedKotSummary[];
      }
      const list = await orderRepo.query(
        `SELECT id, kot_number AS "kotNumber", kitchen_station AS "kitchenStation", status
         FROM kots WHERE tenant_id=$1 AND outlet_id=$2 AND order_id=$3 AND NOT is_void_kot
         ORDER BY created_at DESC LIMIT 10`,
        [...scope, orderId],
      );
      return list as ConfirmedKotSummary[];
    };

    const toOrderSummary = (ord: any) => ({
      id: String(ord.id),
      orderNumber: String(ord.orderNumber ?? ord.order_number),
      status: String(ord.status),
      totalPaise: Number(ord.totalPaise ?? ord.total_paise ?? 0),
      tableId: (ord.tableId ?? ord.table_id ?? null) as string | null,
    });

    const saveLog = async (orderId: string, mode: 'created' | 'appended', kotIds: string[], existingLogId?: string) => {
      const payload = JSON.stringify({ orderId, mode, kotIds });
      if (existingLogId) {
        await aiLogRepo.update({ id: existingLogId, tenantId: actor.tenantId, outletId: actor.outletId }, { response: payload });
        return;
      }
      await aiLogRepo.save(
        aiLogRepo.create({
          tenantId: actor.tenantId,
          outletId: actor.outletId,
          userId: actor.userId,
          feature: 'owner_order_confirm',
          prompt: clientOrderId,
          response: payload,
        }),
      );
    };

    const finishExisting = async (
      orderRow: any,
      mode: 'created' | 'appended',
      kotIds: string[],
      logId?: string,
    ): Promise<ConfirmOrderDraftResult> => {
      let summary = toOrderSummary(orderRow);
      let kots: ConfirmedKotSummary[] = [];
      let unprintedStations: string[] | undefined;

      if (summary.status !== 'void' && summary.status !== 'settled') {
        const shouldSendKot =
          (mode === 'created' && summary.status === 'open') ||
          (mode === 'appended' && kotIds.length === 0);
        if (shouldSendKot) {
          const sent = await ordersService.sendKot(actor, summary.id);
          summary = toOrderSummary(sent.order);
          kots = (sent.kots ?? []).map((k: any) => ({
            id: String(k.id),
            kotNumber: String(k.kotNumber),
            kitchenStation: String(k.kitchenStation),
            status: String(k.status),
          }));
          unprintedStations = sent.unprintedStations;
          await saveLog(summary.id, mode, kots.map((k) => k.id), logId);
        }
      }
      if (!kots.length) {
        kots = await loadKots(summary.id, kotIds.length ? kotIds : undefined);
      }
      const tbl = summary.tableId ? await loadTable(summary.tableId) : await loadTable(tableId);
      const table = {
        id: tbl?.id ?? tableId,
        code: tbl?.code ?? 'Table',
        name: tbl?.name ?? tbl?.code ?? 'Table',
      };
      return {
        order: summary,
        table,
        kots,
        mode,
        deduplicated: true,
        ...(unprintedStations?.length ? { unprintedStations } : {}),
        answer: summaryText(mode, summary.orderNumber, table.code, kots),
      };
    };

    // 1. Check durable idempotency for a previously created order.
    const [existingOrder] = await orderRepo.query(
      `SELECT id, order_number, status, total_paise, table_id
       FROM orders WHERE tenant_id=$1 AND outlet_id=$2 AND client_order_id=$3 LIMIT 1`,
      [...scope, scopedClientOrderId],
    );
    if (existingOrder) {
      const [prevLog] = await orderRepo.query(
        `SELECT id, response FROM ai_logs
         WHERE tenant_id=$1 AND outlet_id=$2 AND feature='owner_order_confirm' AND prompt=$3
         ORDER BY created_at DESC LIMIT 1`,
        [...scope, clientOrderId],
      );
      let prevKotIds: string[] = [];
      if (prevLog?.response) {
        try {
          const parsed = JSON.parse(prevLog.response);
          if (Array.isArray(parsed?.kotIds)) prevKotIds = parsed.kotIds;
        } catch {
          prevKotIds = [];
        }
      }
      return finishExisting(existingOrder, 'created', prevKotIds, prevLog?.id);
    }

    // 2. Check durable idempotency for a previously appended running-table confirmation.
    const [existingLog] = await orderRepo.query(
      `SELECT id, response FROM ai_logs
       WHERE tenant_id=$1 AND outlet_id=$2 AND feature='owner_order_confirm' AND prompt=$3
       ORDER BY created_at DESC LIMIT 1`,
      [...scope, clientOrderId],
    );
    if (existingLog?.response) {
      let parsed: { orderId?: string; mode?: 'created' | 'appended'; kotIds?: string[] } | undefined;
      try {
        parsed = JSON.parse(existingLog.response);
      } catch {
        parsed = undefined;
      }
      if (parsed?.orderId && UUID_RE.test(parsed.orderId)) {
        const [ord] = await orderRepo.query(
          `SELECT id, order_number, status, total_paise, table_id
           FROM orders WHERE tenant_id=$1 AND outlet_id=$2 AND id=$3 LIMIT 1`,
          [...scope, parsed.orderId],
        );
        if (ord) {
          return finishExisting(
            ord,
            parsed.mode === 'appended' ? 'appended' : 'created',
            Array.isArray(parsed.kotIds) ? parsed.kotIds : [],
            existingLog.id,
          );
        }
      }
    }

    // 3. Re-check menu items (availability, dine-in eligibility, outlet scope).
    const requestedIds = items.map((i) => i.itemId);
    const dbItems = (await orderRepo.query(
      `SELECT id, name, is_available, dine_in_available
       FROM items
       WHERE tenant_id=$1 AND outlet_id=$2 AND deleted_at IS NULL AND id = ANY($3::uuid[])`,
      [...scope, requestedIds],
    )) as Array<{
      id: string;
      name: string;
      is_available: boolean;
      dine_in_available?: boolean | null;
    }>;

    const itemById = new Map(dbItems.map((i) => [i.id, i]));
    const itemIssues: string[] = [];
    for (const req of items) {
      const found = itemById.get(req.itemId);
      if (!found) itemIssues.push('An item is no longer on this outlet menu.');
      else if (!found.is_available) itemIssues.push(`${found.name} is currently unavailable.`);
      else if (found.dine_in_available === false) itemIssues.push(`${found.name} is unavailable for dine-in.`);
    }
    if (itemIssues.length) {
      throw new BadRequestException([...new Set(itemIssues)].join(' '));
    }

    // 4. Verify table state matches what the user selected.
    const tableRow = await loadTable(tableId);
    if (!tableRow) {
      throw new NotFoundException('Table not found in this outlet.');
    }
    if (tableRow.merged_into_table_id) {
      throw new BadRequestException('This table is merged into another table. Select the main table.');
    }
    if (tableRow.status === 'billed') {
      throw new ConflictException('This table is already billed. Choose another table.');
    }

    let activeOrder:
      | { id: string; order_number: string; status: string; total_paise: number; table_id: string | null }
      | undefined;
    if (tableRow.active_order_id) {
      const [found] = await orderRepo.query(
        `SELECT id, order_number, status, total_paise, table_id
         FROM orders WHERE tenant_id=$1 AND outlet_id=$2 AND id=$3 LIMIT 1`,
        [...scope, tableRow.active_order_id],
      );
      if (found && !['settled', 'void'].includes(found.status)) activeOrder = found;
    }
    if (!activeOrder) {
      const [found] = await orderRepo.query(
        `SELECT id, order_number, status, total_paise, table_id
         FROM orders
         WHERE tenant_id=$1 AND outlet_id=$2 AND table_id=$3
           AND order_type='dine_in' AND status NOT IN ('settled','void')
         ORDER BY updated_at DESC LIMIT 1`,
        [...scope, tableRow.id],
      );
      if (found) activeOrder = found;
    }

    const tableSummary = { id: tableRow.id, code: tableRow.code, name: tableRow.name };

    // Case A: User selected a free (or seated check-in) table -> create brand new order & send KOT.
    if (expectedOrderId === null) {
      if (tableRow.status !== 'free' || activeOrder) {
        throw new ConflictException(
          'This table is now occupied. Refresh tables and confirm before adding to its running order.',
        );
      }
      const created = await ordersService.createOrSyncOrder(
        actor,
        {
          clientOrderId: scopedClientOrderId,
          orderType: 'dine_in',
          tableId: tableRow.id,
          items,
        },
        'live',
      );
      const createdOrderId = created.order.id;
      const sent = await ordersService.sendKot(actor, createdOrderId);
      const kots: ConfirmedKotSummary[] = (sent.kots ?? []).map((k: any) => ({
        id: String(k.id),
        kotNumber: String(k.kotNumber),
        kitchenStation: String(k.kitchenStation),
        status: String(k.status),
      }));
      const orderSummary = toOrderSummary(sent.order);
      await saveLog(
        orderSummary.id,
        'created',
        kots.map((k) => k.id),
      );
      return {
        order: orderSummary,
        table: tableSummary,
        kots,
        mode: 'created',
        deduplicated: false,
        ...(sent.unprintedStations?.length ? { unprintedStations: sent.unprintedStations } : {}),
        answer: summaryText('created', orderSummary.orderNumber, tableSummary.code, kots),
      };
    }

    // Case B: User selected a running table -> append items to its active order & send KOT delta.
    if (!activeOrder || activeOrder.id !== expectedOrderId) {
      throw new ConflictException('The running order on this table changed. Refresh tables and try again.');
    }
    if (activeOrder.status === 'billed') {
      throw new ConflictException('This table is already billed. Choose another table.');
    }

    const appended = await ordersService.openOrJoinTableOrder(actor, tableRow.id, { items });
    const targetOrderId = appended.order.id;
    // Record before sendKot so a retry after a KOT failure only sends the missing KOT and never duplicates items.
    const pendingLog = await aiLogRepo.save(
      aiLogRepo.create({
        tenantId: actor.tenantId,
        outletId: actor.outletId,
        userId: actor.userId,
        feature: 'owner_order_confirm',
        prompt: clientOrderId,
        response: JSON.stringify({ orderId: targetOrderId, mode: 'appended', kotIds: [] }),
      }),
    );

    const sent = await ordersService.sendKot(actor, targetOrderId);
    const kots: ConfirmedKotSummary[] = (sent.kots ?? []).map((k: any) => ({
      id: String(k.id),
      kotNumber: String(k.kotNumber),
      kitchenStation: String(k.kitchenStation),
      status: String(k.status),
    }));
    await saveLog(
      targetOrderId,
      'appended',
      kots.map((k) => k.id),
      pendingLog.id,
    );
    const orderSummary = toOrderSummary(sent.order);
    return {
      order: orderSummary,
      table: tableSummary,
      kots,
      mode: 'appended',
      deduplicated: false,
      ...(sent.unprintedStations?.length ? { unprintedStations: sent.unprintedStations } : {}),
      answer: summaryText('appended', orderSummary.orderNumber, tableSummary.code, kots),
    };
  };

  const promise = run();
  inFlight.set(lockKey, promise);
  try {
    return await promise;
  } finally {
    if (inFlight.get(lockKey) === promise) inFlight.delete(lockKey);
  }
}
