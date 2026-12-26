import type { Repository } from 'typeorm';
import type { AuthenticatedUser } from '../auth/decorators/auth.decorators';
import { PermissionKey } from '../auth/constants/permissions.constant';
import type { OrderEntity } from '../orders/entities/order.entity';
import { reportWindow } from './resto-ai';
import { recentInvoices } from './recent-invoices';
import type { OrderDraft, OrderDraftLine } from './assistant-operations';

export type AiProposal = {
  id: string;
  name: string;
  isAvailable: boolean;
  outletId: string;
};

export type AiOrderDraft = OrderDraft & {
  suggestedTableId?: string;
  suggestedTableCode?: string;
};

export type AiSideEffects = {
  orderDraft?: AiOrderDraft;
  proposal?: AiProposal;
  invoices?: any[];
  draft?: boolean;
  draftText?: string;
  suggestions?: string[];
  intent?: string;
  toolsUsed: string[];
};

export type ToolSpec = {
  name: string;
  description: string;
  parameters: Record<string, any>;
  allowed: (actor: AuthenticatedUser) => boolean;
  execute: (
    repo: Repository<OrderEntity>,
    actor: AuthenticatedUser,
    args: Record<string, any>,
    effects: AiSideEffects,
    now: Date,
  ) => Promise<Record<string, any>>;
};

const money = (paise: number) => '₹' + (Number(paise || 0) / 100).toFixed(2);
const num = (v: unknown) => Number(v ?? 0) || 0;
const hasFeature = (actor: AuthenticatedUser, ...keys: string[]) =>
  keys.some((k) => actor.features?.includes(k));
const hasPerm = (actor: AuthenticatedUser, ...keys: string[]) =>
  keys.some((k) => actor.permissions?.includes(k));

const PERIOD_DAYS: Record<string, number> = {
  today: 0,
  yesterday: 1,
  last_7_days: 6,
  last_30_days: 29,
};

const IST_OFFSET_MS = 330 * 60000;
const DAY_MS = 86400000;

function istWindow(now: Date, periodRaw?: string): { start: Date | null; end: Date; label: string; priorStart?: Date; priorEnd?: Date } {
  const p = String(periodRaw || 'today').toLowerCase().trim();
  const midnight = Math.floor((now.getTime() + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS;
  if (p === 'all_time' || p === 'all') {
    return { start: null, end: now, label: 'All time (IST)' };
  }
  if (p === 'this_month' || p === 'month') {
    const ist = new Date(now.getTime() + IST_OFFSET_MS);
    const monthStartUtc = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_OFFSET_MS;
    const prevMonthStartUtc = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() - 1, 1) - IST_OFFSET_MS;
    return {
      start: new Date(monthStartUtc),
      end: now,
      label: 'This month so far (IST)',
      priorStart: new Date(prevMonthStartUtc),
      priorEnd: new Date(monthStartUtc),
    };
  }
  if (p === 'yesterday') {
    const [start, end] = reportWindow(now, 'yesterday');
    return {
      start,
      end,
      label: 'Yesterday (IST)',
      priorStart: new Date(start!.getTime() - DAY_MS),
      priorEnd: start!,
    };
  }
  if (p in PERIOD_DAYS && p !== 'today') {
    const days = PERIOD_DAYS[p];
    const start = new Date(midnight - days * DAY_MS);
    const priorStart = new Date(start.getTime() - (days + 1) * DAY_MS);
    return {
      start,
      end: now,
      label: `Last ${days + 1} days (IST)`,
      priorStart,
      priorEnd: start,
    };
  }
  const start = new Date(midnight);
  return {
    start,
    end: now,
    label: 'Today so far (IST)',
    priorStart: new Date(midnight - DAY_MS),
    priorEnd: new Date(midnight),
  };
}

function istDateString(d: Date): string {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function cleanText(v: unknown, max = 120): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function cleanSearch(v: unknown): string {
  return cleanText(v, 80).replace(/[%_\\]/g, ' ').trim();
}

export const HOTEL_AI_TOOLS: ToolSpec[] = [
  {
    name: 'get_outlet_info',
    description: 'Get current restaurant/outlet details (name, type, address, table count, active menu count, GSTIN status, available modules).',
    parameters: { type: 'object', properties: {} },
    allowed: () => true,
    execute: async (repo, actor) => {
      const [outlet] = await repo.query(
        `SELECT name, code, outlet_type, address, phone, (gstin IS NOT NULL AND gstin <> '') AS has_gstin
         FROM outlets WHERE tenant_id=$1 AND id=$2 LIMIT 1`,
        [actor.tenantId, actor.outletId],
      );
      const [counts] = await repo.query(
        `SELECT
           (SELECT count(*)::int FROM tables WHERE tenant_id=$1 AND outlet_id=$2 AND merged_into_table_id IS NULL) AS tables,
           (SELECT count(*)::int FROM items WHERE tenant_id=$1 AND outlet_id=$2 AND deleted_at IS NULL) AS total_items,
           (SELECT count(*)::int FROM items WHERE tenant_id=$1 AND outlet_id=$2 AND deleted_at IS NULL AND is_available) AS available_items,
           (SELECT count(*)::int FROM categories WHERE tenant_id=$1 AND outlet_id=$2 AND deleted_at IS NULL AND is_active) AS categories`,
        [actor.tenantId, actor.outletId],
      );
      return {
        outlet: outlet || { name: 'Current outlet' },
        counts,
        enabledFeatures: actor.features ?? [],
        userRole: actor.roleName,
      };
    },
  },

  {
    name: 'get_sales_summary',
    description:
      'Get live restaurant sales metrics for an IST period: gross sales, settled bill count, average bill value, discounts, GST (CGST/SGST), service & delivery charges, void bills, running/billed count, payment method breakdown (cash/UPI/card), order type breakdown (dine_in/takeout/delivery), and comparison with prior period.',
    parameters: {
      type: 'object',
      properties: {
        period: {
          type: 'string',
          enum: ['today', 'yesterday', 'last_7_days', 'last_30_days', 'this_month', 'all_time'],
          description: 'IST time window to summarize.',
        },
      },
    },
    allowed: (a) => hasFeature(a, 'reports') && hasPerm(a, PermissionKey.VIEW_REPORTS),
    execute: async (repo, actor, args, effects, now) => {
      effects.intent = 'sales';
      const w = istWindow(now, args.period);
      const scope = [actor.tenantId, actor.outletId];
      const [s] = await repo.query(
        `SELECT
           count(*) FILTER (WHERE status='settled')::int AS settled_bills,
           count(*) FILTER (WHERE status='void')::int AS void_bills,
           count(*) FILTER (WHERE status IN ('open','kot_sent','billed'))::int AS running_now,
           count(*) FILTER (WHERE status='billed')::int AS billed_now,
           coalesce(sum(total_paise) FILTER (WHERE status='settled'),0)::bigint AS sales_paise,
           coalesce(sum(subtotal_paise) FILTER (WHERE status='settled'),0)::bigint AS subtotal_paise,
           coalesce(sum(discount_paise) FILTER (WHERE status='settled'),0)::bigint AS discount_paise,
           coalesce(sum(gst_paise) FILTER (WHERE status='settled'),0)::bigint AS gst_paise,
           coalesce(sum(cgst_paise) FILTER (WHERE status='settled'),0)::bigint AS cgst_paise,
           coalesce(sum(sgst_paise) FILTER (WHERE status='settled'),0)::bigint AS sgst_paise,
           coalesce(sum(service_charge_paise) FILTER (WHERE status='settled'),0)::bigint AS service_charge_paise,
           coalesce(sum(delivery_charge_paise) FILTER (WHERE status='settled'),0)::bigint AS delivery_charge_paise
         FROM orders
         WHERE tenant_id=$1 AND outlet_id=$2 AND payment_mode='live'
           AND ($3::timestamptz IS NULL OR created_at >= $3) AND created_at < $4`,
        [...scope, w.start, w.end],
      );
      const byType = await repo.query(
        `SELECT order_type, count(*)::int AS bills, coalesce(sum(total_paise),0)::bigint AS sales_paise
         FROM orders
         WHERE tenant_id=$1 AND outlet_id=$2 AND payment_mode='live' AND status='settled'
           AND ($3::timestamptz IS NULL OR created_at >= $3) AND created_at < $4
         GROUP BY order_type ORDER BY sales_paise DESC`,
        [...scope, w.start, w.end],
      );
      const byPayment = await repo.query(
        `SELECT p.method, count(*)::int AS count, coalesce(sum(p.amount_paise - coalesce(p.refunded_paise,0)),0)::bigint AS net_paise
         FROM payments p
         JOIN orders o ON o.id=p.order_id AND o.tenant_id=p.tenant_id AND o.outlet_id=p.outlet_id
         WHERE p.tenant_id=$1 AND p.outlet_id=$2 AND p.payment_mode='live' AND o.payment_mode='live'
           AND p.status = 'captured'
           AND ($3::timestamptz IS NULL OR o.created_at >= $3) AND o.created_at < $4
         GROUP BY p.method ORDER BY net_paise DESC`,
        [...scope, w.start, w.end],
      );
      let prior: { salesPaise: number; sales: string; bills: number; diff: string; pctChange?: string } | undefined;
      if (w.priorStart && w.priorEnd) {
        const [p] = await repo.query(
          `SELECT count(*) FILTER (WHERE status='settled')::int AS bills,
                  coalesce(sum(total_paise) FILTER (WHERE status='settled'),0)::bigint AS sales_paise
           FROM orders
           WHERE tenant_id=$1 AND outlet_id=$2 AND payment_mode='live'
             AND created_at >= $3 AND created_at < $4`,
          [...scope, w.priorStart, w.priorEnd],
        );
        const cur = num(s.sales_paise);
        const prev = num(p.sales_paise);
        prior = {
          salesPaise: prev,
          sales: money(prev),
          bills: num(p.bills),
          diff: (cur >= prev ? '+' : '−') + money(Math.abs(cur - prev)),
          ...(prev > 0 ? { pctChange: (((cur - prev) * 100) / prev).toFixed(1) + '%' } : {}),
        };
      }
      const salesPaise = num(s.sales_paise);
      const bills = num(s.settled_bills);
      return {
        period: w.label,
        grossSales: money(salesPaise),
        grossSalesPaise: salesPaise,
        settledBills: bills,
        averageBill: bills > 0 ? money(Math.round(salesPaise / bills)) : money(0),
        subtotal: money(num(s.subtotal_paise)),
        discounts: money(num(s.discount_paise)),
        gstTotal: money(num(s.gst_paise)),
        cgst: money(num(s.cgst_paise)),
        sgst: money(num(s.sgst_paise)),
        serviceCharge: money(num(s.service_charge_paise)),
        deliveryAndPackingCharge: money(num(s.delivery_charge_paise)),
        voidBills: num(s.void_bills),
        activeOrdersInPeriod: num(s.running_now),
        billedOrdersInPeriod: num(s.billed_now),
        orderTypes: byType.map((r: any) => ({ type: r.order_type, bills: r.bills, sales: money(num(r.sales_paise)) })),
        paymentMethods: byPayment.map((r: any) => ({ method: r.method, count: r.count, amount: money(num(r.net_paise)) })),
        ...(prior ? { comparisonWithPriorPeriod: prior } : {}),
      };
    },
  },

  {
    name: 'get_dish_sales',
    description:
      'Get top-selling (or slowest) dishes, OR check how many units and how much revenue a specific dish generated in an IST period.',
    parameters: {
      type: 'object',
      properties: {
        period: {
          type: 'string',
          enum: ['today', 'yesterday', 'last_7_days', 'last_30_days', 'this_month', 'all_time'],
        },
        dishName: { type: 'string', description: 'Optional dish name filter (partial match supported).' },
        order: { type: 'string', enum: ['top', 'bottom'], description: 'Sort by highest or lowest qty sold.' },
        limit: { type: 'integer', description: 'Number of dishes to return (1-20, default 10).' },
      },
    },
    allowed: (a) => hasFeature(a, 'reports') && hasPerm(a, PermissionKey.VIEW_REPORTS),
    execute: async (repo, actor, args, effects, now) => {
      effects.intent = 'dishes';
      const w = istWindow(now, args.period);
      const dish = cleanSearch(args.dishName);
      const limit = Math.max(1, Math.min(20, Math.floor(num(args.limit) || 10)));
      const dir = args.order === 'bottom' ? 'ASC' : 'DESC';
      const rows = await repo.query(
        `SELECT i.item_name AS name,
                coalesce(sum(i.quantity),0)::int AS qty,
                count(DISTINCT o.id)::int AS bills,
                coalesce(sum(i.total_paise),0)::bigint AS revenue_paise
         FROM orders o
         JOIN order_items i ON i.order_id=o.id AND i.tenant_id=o.tenant_id AND i.outlet_id=o.outlet_id
         WHERE o.tenant_id=$1 AND o.outlet_id=$2 AND o.payment_mode='live' AND o.status='settled'
           AND NOT i.is_voided
           AND ($3::timestamptz IS NULL OR o.created_at >= $3) AND o.created_at < $4
           AND ($5 = '' OR lower(i.item_name) LIKE '%' || lower($5) || '%')
         GROUP BY i.item_name
         ORDER BY qty ${dir}, revenue_paise ${dir}, i.item_name
         LIMIT $6`,
        [actor.tenantId, actor.outletId, w.start, w.end, dish, limit],
      );
      return {
        period: w.label,
        filter: dish || null,
        dishes: rows.map((r: any) => ({
          name: r.name,
          quantitySold: r.qty,
          bills: r.bills,
          revenue: money(num(r.revenue_paise)),
          revenuePaise: num(r.revenue_paise),
        })),
      };
    },
  },

  {
    name: 'get_expenses_summary',
    description: 'Get expenses summary (total, GST, category breakdown, recent entries) and approximate net (sales minus expenses) for an IST period.',
    parameters: {
      type: 'object',
      properties: {
        period: {
          type: 'string',
          enum: ['today', 'yesterday', 'last_7_days', 'last_30_days', 'this_month', 'all_time'],
        },
      },
    },
    allowed: (a) => hasFeature(a, 'expenses', 'reports') && hasPerm(a, PermissionKey.VIEW_REPORTS),
    execute: async (repo, actor, args, effects, now) => {
      effects.intent = 'expenses';
      const w = istWindow(now, args.period);
      const startDay = w.start ? istDateString(w.start) : null;
      const endDay = istDateString(new Date(w.end.getTime() - (args.period === 'yesterday' ? 1 : 0)));
      const [tot] = await repo.query(
        `SELECT count(*)::int AS count,
                coalesce(sum(amount_paise),0)::bigint AS total_paise,
                coalesce(sum(gst_paise),0)::bigint AS gst_paise
         FROM expenses
         WHERE tenant_id=$1 AND outlet_id=$2
           AND ($3::text IS NULL OR expense_date >= $3) AND expense_date <= $4`,
        [actor.tenantId, actor.outletId, startDay, endDay],
      );
      const byCat = await repo.query(
        `SELECT category, count(*)::int AS count, coalesce(sum(amount_paise),0)::bigint AS total_paise
         FROM expenses
         WHERE tenant_id=$1 AND outlet_id=$2
           AND ($3::text IS NULL OR expense_date >= $3) AND expense_date <= $4
         GROUP BY category ORDER BY total_paise DESC LIMIT 10`,
        [actor.tenantId, actor.outletId, startDay, endDay],
      );
      const recent = await repo.query(
        `SELECT category, amount_paise, expense_date, payment_method, notes
         FROM expenses
         WHERE tenant_id=$1 AND outlet_id=$2
           AND ($3::text IS NULL OR expense_date >= $3) AND expense_date <= $4
         ORDER BY expense_date DESC, created_at DESC LIMIT 8`,
        [actor.tenantId, actor.outletId, startDay, endDay],
      );
      const [salesRow] = await repo.query(
        `SELECT coalesce(sum(total_paise),0)::bigint AS sales_paise
         FROM orders WHERE tenant_id=$1 AND outlet_id=$2 AND payment_mode='live' AND status='settled'
           AND ($3::timestamptz IS NULL OR created_at >= $3) AND created_at < $4`,
        [actor.tenantId, actor.outletId, w.start, w.end],
      );
      const expTotal = num(tot.total_paise);
      const salesTotal = num(salesRow.sales_paise);
      return {
        period: w.label,
        dateRange: { from: startDay ?? 'beginning', to: endDay },
        expenseCount: num(tot.count),
        totalExpenses: money(expTotal),
        expenseGst: money(num(tot.gst_paise)),
        grossSales: money(salesTotal),
        approxNetAfterExpenses: money(salesTotal - expTotal),
        byCategory: byCat.map((r: any) => ({ category: r.category, count: r.count, amount: money(num(r.total_paise)) })),
        recentExpenses: recent.map((r: any) => ({
          date: r.expense_date,
          category: r.category,
          amount: money(num(r.amount_paise)),
          method: r.payment_method,
          notes: r.notes || undefined,
        })),
      };
    },
  },

  {
    name: 'get_recent_invoices',
    description: 'Fetch the latest settled live sales invoices (1-10) so the user can download their PDF copies.',
    parameters: {
      type: 'object',
      properties: {
        count: { type: 'integer', description: 'Number of invoices to fetch (1-10, default 3).' },
      },
    },
    allowed: (a) => hasFeature(a, 'orders') && hasPerm(a, PermissionKey.SETTLE_BILL) && hasPerm(a, PermissionKey.VIEW_REPORTS),
    execute: async (repo, actor, args, effects) => {
      const count = Math.max(1, Math.min(10, Math.floor(num(args.count) || 3)));
      const res = await recentInvoices(repo, actor, `last ${count} invoices`);
      if (res?.invoices) {
        effects.invoices = res.invoices;
        effects.intent = 'invoices';
      }
      return {
        count: res?.invoices?.length ?? 0,
        invoices: (res?.invoices ?? []).map((b: any) => ({
          orderNumber: b.orderNumber,
          total: money(b.totalPaise),
          orderType: b.orderType,
          createdAt: b.createdAt,
        })),
      };
    },
  },

  {
    name: 'get_tables_status',
    description:
      'Get live floor table status (free, seated, reserved, running, billed) with capacity, active order total, and best free table suggestions for a given guest partySize.',
    parameters: {
      type: 'object',
      properties: {
        partySize: { type: 'integer', description: 'Optional number of guests to suggest best free tables for the next 90 minutes.' },
        onlyFree: { type: 'boolean', description: 'If true, only list free tables.' },
      },
    },
    allowed: (a) => hasFeature(a, 'tables', 'pos', 'orders'),
    execute: async (repo, actor, args, effects, now) => {
      effects.intent = 'tables';
      const partySize = args.partySize ? Math.max(1, Math.min(99, Math.floor(num(args.partySize)))) : null;
      const rows = await repo.query(
        `SELECT t.id, t.code, t.name, t.capacity, t.status, t.active_order_id, a.name AS area_name,
                o.order_number, o.status AS order_status, o.total_paise, o.guest_count,
                EXISTS (
                  SELECT 1 FROM reservations r
                  WHERE r.tenant_id=t.tenant_id AND r.outlet_id=t.outlet_id
                    AND r.table_id=t.id AND r.status NOT IN ('cancelled','no_show','completed')
                    AND r.reserved_at < $3::timestamptz + interval '90 minutes'
                    AND r.reserved_at + r.expected_duration_minutes * interval '1 minute' > $3
                ) AS has_reservation,
                EXISTS (
                  SELECT 1 FROM waitlist_entries w
                  WHERE w.tenant_id=t.tenant_id AND w.outlet_id=t.outlet_id
                    AND w.assigned_table_id=t.id AND w.status='notified'
                ) AS has_waitlist_hold
         FROM tables t
         LEFT JOIN areas a ON a.id=t.area_id AND a.tenant_id=t.tenant_id
         LEFT JOIN orders o ON o.id=t.active_order_id AND o.tenant_id=t.tenant_id
         WHERE t.tenant_id=$1 AND t.outlet_id=$2 AND t.merged_into_table_id IS NULL
         ORDER BY a.sort_order NULLS LAST, t.code LIMIT 80`,
        [actor.tenantId, actor.outletId, now],
      );
      const formatted = rows.map((t: any) => {
        const running = Boolean(t.active_order_id && t.order_status && !['settled', 'void'].includes(t.order_status));
        const liveStatus = running
          ? t.order_status === 'billed' ? 'billed' : 'running'
          : t.status === 'free' && t.has_waitlist_hold
            ? 'waitlist_hold'
            : t.status === 'free' && t.has_reservation
              ? 'reserved'
              : t.status;
        return {
          code: t.code,
          name: t.name,
          area: t.area_name || 'Main',
          capacity: t.capacity,
          status: liveStatus,
          ...(running ? { orderNumber: t.order_number, runningTotal: money(num(t.total_paise)), guests: t.guest_count } : {}),
        };
      });
      const free = formatted.filter((t: any) => t.status === 'free');
      const suggested = partySize
        ? [...free].filter((t: any) => t.capacity >= partySize).sort((a: any, b: any) => a.capacity - b.capacity || a.code.localeCompare(b.code)).slice(0, 5)
        : undefined;
      return {
        summary: {
          total: formatted.length,
          free: free.length,
          running: formatted.filter((t: any) => t.status === 'running').length,
          billed: formatted.filter((t: any) => t.status === 'billed').length,
          reservedOrHeld: formatted.filter((t: any) => t.status === 'reserved' || t.status === 'waitlist_hold').length,
        },
        ...(suggested ? { bestTablesForGuests: { partySize, tables: suggested } } : {}),
        tables: args.onlyFree ? free : formatted,
      };
    },
  },

  {
    name: 'get_running_orders',
    description: 'List currently active POS orders (open, kot_sent, billed) with table code, order type, total, item count, and age in minutes.',
    parameters: { type: 'object', properties: {} },
    allowed: (a) => hasFeature(a, 'pos', 'orders'),
    execute: async (repo, actor, _args, effects, now) => {
      effects.intent = 'running';
      const rows = await repo.query(
        `SELECT o.order_number, o.order_type, o.status, o.total_paise, o.guest_count, o.source,
                o.cancellation_status, t.code AS table_code,
                floor(extract(epoch from ($3::timestamptz - o.created_at))/60)::int AS mins_open,
                (SELECT coalesce(sum(oi.quantity),0)::int FROM order_items oi WHERE oi.order_id=o.id AND NOT oi.is_voided) AS items_count
         FROM orders o
         LEFT JOIN tables t ON t.id=o.table_id AND t.tenant_id=o.tenant_id
         WHERE o.tenant_id=$1 AND o.outlet_id=$2 AND o.payment_mode='live'
           AND o.status IN ('open','kot_sent','billed')
         ORDER BY o.created_at ASC LIMIT 30`,
        [actor.tenantId, actor.outletId, now],
      );
      return {
        count: rows.length,
        totalOpenValue: money(rows.reduce((s: number, r: any) => s + num(r.total_paise), 0)),
        orders: rows.map((r: any) => ({
          orderNumber: r.order_number,
          type: r.order_type,
          table: r.table_code || null,
          status: r.status,
          items: r.items_count,
          total: money(num(r.total_paise)),
          minutesOpen: r.mins_open,
          ...(r.cancellation_status && r.cancellation_status !== 'none' ? { cancelStatus: r.cancellation_status } : {}),
        })),
      };
    },
  },

  {
    name: 'get_kitchen_status',
    description: 'Get live Kitchen Display System (KDS) tickets: active/preparing/ready KOTs, station breakdown, and late KOTs waiting over minMinutes (default 15).',
    parameters: {
      type: 'object',
      properties: {
        lateOnly: { type: 'boolean', description: 'If true, only return tickets waiting >= minMinutes.' },
        minMinutes: { type: 'integer', description: 'Minutes threshold for late KOTs (default 15).' },
      },
    },
    allowed: (a) => hasFeature(a, 'kds') && hasPerm(a, PermissionKey.UPDATE_KDS, PermissionKey.VIEW_REPORTS),
    execute: async (repo, actor, args, effects, now) => {
      effects.intent = 'delays';
      const minMins = Math.max(1, Math.min(240, Math.floor(num(args.minMinutes) || 15)));
      const rows = await repo.query(
        `SELECT k.kot_number, k.kitchen_station, k.status, k.items, o.order_number, t.code AS table_code,
                floor(extract(epoch from ($3::timestamptz - k.created_at))/60)::int AS mins_waiting
         FROM kots k
         JOIN orders o ON o.id=k.order_id AND o.tenant_id=k.tenant_id AND o.outlet_id=k.outlet_id
         LEFT JOIN tables t ON t.id=o.table_id AND t.tenant_id=o.tenant_id
         WHERE k.tenant_id=$1 AND k.outlet_id=$2 AND k.payment_mode='live' AND o.payment_mode='live'
           AND o.status IN ('open','kot_sent','billed') AND NOT k.is_void_kot
           AND k.status IN ('new','preparing','ready')
           AND ($4::boolean = false OR (k.status IN ('new','preparing') AND k.created_at <= $3::timestamptz - ($5::int * interval '1 minute')))
         ORDER BY k.created_at ASC LIMIT 25`,
        [actor.tenantId, actor.outletId, now, Boolean(args.lateOnly), minMins],
      );
      const lateCount = rows.filter((r: any) => ['new', 'preparing'].includes(r.status) && num(r.mins_waiting) >= minMins).length;
      return {
        activeTickets: rows.length,
        lateThresholdMinutes: minMins,
        lateCount,
        tickets: rows.map((r: any) => ({
          kotNumber: r.kot_number,
          orderNumber: r.order_number,
          table: r.table_code || 'Takeaway/Delivery',
          station: r.kitchen_station,
          status: r.status,
          minutesWaiting: r.mins_waiting,
          items: Array.isArray(r.items) ? r.items.map((it: any) => `${it.quantity}x ${it.itemName}`).slice(0, 6) : [],
        })),
      };
    },
  },

  {
    name: 'get_online_orders',
    description: 'Check recent QR / online ordering queue (pending, accepted, preparing, ready, completed).',
    parameters: {
      type: 'object',
      properties: {
        activeOnly: { type: 'boolean', description: 'Return only non-completed/non-cancelled orders.' },
      },
    },
    allowed: (a) => hasFeature(a, 'online_orders') && hasPerm(a, PermissionKey.CREATE_ORDER, PermissionKey.SETTLE_BILL, PermissionKey.VIEW_REPORTS),
    execute: async (repo, actor, args) => {
      const rows = await repo.query(
        `SELECT order_number, source, order_type, table_code, online_status, payment_status,
                total_paise, customer_name, created_at
         FROM online_orders
         WHERE tenant_id=$1 AND outlet_id=$2
           AND ($3::boolean = false OR online_status NOT IN ('completed','cancelled','rejected'))
         ORDER BY created_at DESC LIMIT 20`,
        [actor.tenantId, actor.outletId, Boolean(args.activeOnly)],
      );
      return {
        count: rows.length,
        orders: rows.map((r: any) => ({
          orderNumber: r.order_number,
          source: r.source,
          type: r.order_type,
          table: r.table_code || null,
          status: r.online_status,
          paymentStatus: r.payment_status,
          total: money(num(r.total_paise)),
          customer: r.customer_name || undefined,
        })),
      };
    },
  },

  {
    name: 'search_menu',
    description:
      'Search or browse menu items in the current outlet (by name keyword, category, veg/non_veg/egg, availability, or dine-in availability). Always call this before drafting an order if exact item names are uncertain.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional dish name or keyword search.' },
        category: { type: 'string', description: 'Optional category name filter.' },
        dietaryType: { type: 'string', enum: ['veg', 'non_veg', 'egg'] },
        availableOnly: { type: 'boolean' },
        unavailableOnly: { type: 'boolean' },
        limit: { type: 'integer', description: 'Max items (1-80, default 40).' },
      },
    },
    allowed: (a) => hasFeature(a, 'menu', 'pos', 'orders'),
    execute: async (repo, actor, args) => {
      const q = cleanSearch(args.query);
      const cat = cleanSearch(args.category);
      const dietary = ['veg', 'non_veg', 'egg'].includes(args.dietaryType) ? args.dietaryType : '';
      const limit = Math.max(1, Math.min(80, Math.floor(num(args.limit) || 40)));
      const rows = await repo.query(
        `SELECT i.id, i.name, c.name AS category, i.dietary_type, i.base_price_paise, i.discounted_price_paise,
                i.gst_rate, i.gst_mode, i.kitchen_station, i.prep_time_mins, i.is_available, i.dine_in_available,
                i.takeaway_available, i.is_recommended,
                (SELECT coalesce(json_agg(json_build_object('name', v.name, 'pricePaise', v.price_paise)), '[]'::json)
                 FROM item_variants v WHERE v.item_id=i.id AND v.tenant_id=i.tenant_id AND v.deleted_at IS NULL) AS variants
         FROM items i
         LEFT JOIN categories c ON c.id=i.category_id AND c.tenant_id=i.tenant_id
         WHERE i.tenant_id=$1 AND i.outlet_id=$2 AND i.deleted_at IS NULL
           AND ($3 = '' OR lower(i.name) LIKE '%' || lower($3) || '%' OR lower(coalesce(i.description,'')) LIKE '%' || lower($3) || '%' OR lower(coalesce(i.subcategory,'')) LIKE '%' || lower($3) || '%')
           AND ($4 = '' OR lower(coalesce(c.name,'')) LIKE '%' || lower($4) || '%')
           AND ($5 = '' OR i.dietary_type = $5)
           AND ($6::boolean = false OR i.is_available = true)
           AND ($7::boolean = false OR i.is_available = false)
         ORDER BY i.is_available DESC, i.sort_order, i.name
         LIMIT $8`,
        [actor.tenantId, actor.outletId, q, cat, dietary, Boolean(args.availableOnly), Boolean(args.unavailableOnly), limit],
      );
      return {
        count: rows.length,
        items: rows.map((i: any) => ({
          id: i.id,
          name: i.name,
          category: i.category || 'Uncategorized',
          dietary: i.dietary_type,
          price: money(num(i.discounted_price_paise ?? i.base_price_paise)),
          pricePaise: num(i.discounted_price_paise ?? i.base_price_paise),
          gstRate: num(i.gst_rate),
          gstMode: i.gst_mode,
          station: i.kitchen_station,
          prepMins: num(i.prep_time_mins),
          available: Boolean(i.is_available),
          dineInAvailable: i.dine_in_available !== false,
          recommended: Boolean(i.is_recommended),
          variants: Array.isArray(i.variants) && i.variants.length ? i.variants : undefined,
        })),
      };
    },
  },

  {
    name: 'create_order_draft',
    description:
      'Build an interactive POS order draft card so staff can review quantities, select/confirm a table, create the order in POS, and send KOT to kitchen. NEVER claim the order is already placed; tell the user to confirm using the card below. Pass tableCode if the user already mentioned a table like T1 or T3 so it gets pre-selected.',
    parameters: {
      type: 'object',
      required: ['items'],
      properties: {
        items: {
          type: 'array',
          description: 'List of 1-10 dishes to draft.',
          items: {
            type: 'object',
            required: ['quantity'],
            properties: {
              itemId: { type: 'string', description: 'Exact UUID from search_menu (preferred).' },
              itemName: { type: 'string', description: 'Exact menu item name if UUID unavailable.' },
              quantity: { type: 'integer', description: 'Quantity 1-99.' },
            },
          },
        },
        tableCode: { type: 'string', description: 'Optional table code mentioned by user (e.g., T1, T3, A2) to pre-select on the draft card.' },
      },
    },
    allowed: (a) => hasFeature(a, 'pos') && hasPerm(a, PermissionKey.CREATE_ORDER),
    execute: async (repo, actor, args, effects) => {
      const requested = Array.isArray(args.items) ? args.items : [];
      if (!requested.length || requested.length > 10) {
        return { error: 'Provide between 1 and 10 items to create an order draft.' };
      }
      const catalog = await repo.query(
        `SELECT id, name, base_price_paise, discounted_price_paise, gst_rate, gst_mode, is_available, dine_in_available
         FROM items WHERE tenant_id=$1 AND outlet_id=$2 AND deleted_at IS NULL`,
        [actor.tenantId, actor.outletId],
      );
      const byId = new Map<string, any>(catalog.map((i: any) => [i.id, i]));
      const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9\u0a80-\u0aff]+/g, '').trim();
      const issues: string[] = [];
      const merged = new Map<string, OrderDraftLine>();
      for (const req of requested) {
        const qty = Math.floor(num(req?.quantity));
        if (qty < 1 || qty > 99) {
          issues.push(`Invalid quantity (${req?.quantity}) for ${req?.itemName || req?.itemId}`);
          continue;
        }
        let item: any = req?.itemId ? byId.get(String(req.itemId)) : undefined;
        if (!item && req?.itemName) {
          const target = String(req.itemName).trim().toLowerCase();
          const exact = catalog.filter((c: any) => c.name.toLowerCase() === target);
          if (exact.length === 1) item = exact[0];
          else {
            const fuzzy = catalog.filter((c: any) => norm(c.name) === norm(target));
            if (fuzzy.length === 1) item = fuzzy[0];
            else {
              const contains = catalog.filter((c: any) => c.is_available && norm(c.name).includes(norm(target)));
              if (contains.length === 1) item = contains[0];
              else {
                issues.push(
                  contains.length > 1
                    ? `"${req.itemName}" matched multiple dishes: ${contains.slice(0, 5).map((c: any) => c.name).join(', ')}`
                    : `"${req.itemName}" was not found on this outlet menu.`,
                );
                continue;
              }
            }
          }
        }
        if (!item) {
          issues.push(`Item not found: ${req?.itemName || req?.itemId}`);
          continue;
        }
        if (!item.is_available) {
          issues.push(`${item.name} is currently unavailable.`);
          continue;
        }
        if (item.dine_in_available === false) {
          issues.push(`${item.name} is unavailable for dine-in.`);
          continue;
        }
        const price = num(item.discounted_price_paise ?? item.base_price_paise);
        const gstRate = num(item.gst_rate);
        const gstMode: 'inclusive' | 'exclusive' = item.gst_mode === 'inclusive' ? 'inclusive' : 'exclusive';
        const prev = merged.get(item.id);
        if (prev) {
          if (prev.quantity + qty > 99) {
            issues.push(`Keep total quantity of ${item.name} at 99 or less.`);
            continue;
          }
          prev.quantity += qty;
        } else {
          merged.set(item.id, { itemId: item.id, name: item.name, quantity: qty, unitPricePaise: price, gstRate, gstMode });
        }
      }
      if (issues.length) {
        return { error: issues.join(' '), availableSample: catalog.filter((c: any) => c.is_available).slice(0, 8).map((c: any) => c.name) };
      }
      const items = [...merged.values()];
      let total = 0;
      for (const l of items) {
        const base = l.quantity * l.unitPricePaise;
        const inc = l.gstMode === 'inclusive';
        const tax = Math.round((base * l.gstRate) / (inc ? 100 + l.gstRate : 100));
        total += base + (inc ? 0 : tax);
      }
      let suggestedTableId: string | undefined;
      let suggestedTableCode: string | undefined;
      const requestedTable = cleanText(args.tableCode, 32);
      if (requestedTable) {
        const [tbl] = await repo.query(
          `SELECT id, code, status, active_order_id, merged_into_table_id
           FROM tables WHERE tenant_id=$1 AND outlet_id=$2 AND (lower(code)=lower($3) OR lower(name)=lower($3))
           AND merged_into_table_id IS NULL LIMIT 1`,
          [actor.tenantId, actor.outletId, requestedTable],
        );
        if (tbl && tbl.status !== 'billed') {
          suggestedTableId = tbl.id;
          suggestedTableCode = tbl.code;
        }
      }
      effects.intent = 'order';
      effects.draft = true;
      effects.orderDraft = {
        outletId: actor.outletId,
        items,
        estimatedTotalPaise: total,
        ...(suggestedTableId ? { suggestedTableId, suggestedTableCode } : {}),
      };
      return {
        status: 'DRAFT_READY_FOR_CONFIRMATION',
        outletId: actor.outletId,
        items: items.map((i) => ({ name: i.name, quantity: i.quantity, unitPrice: money(i.unitPricePaise), gstRate: i.gstRate, gstMode: i.gstMode })),
        estimatedTotal: money(total),
        ...(suggestedTableCode ? { preselectedTable: suggestedTableCode } : {}),
        note: 'Order has NOT been created yet. Tell the user to review the Order Draft card below, pick/confirm the table, and tap Confirm & Send KOT.',
      };
    },
  },

  {
    name: 'propose_menu_availability',
    description: 'Propose enabling or disabling a single menu item. Shows an explicit confirmation button in the UI; does NOT change the menu yet.',
    parameters: {
      type: 'object',
      required: ['itemName', 'isAvailable'],
      properties: {
        itemName: { type: 'string', description: 'Exact dish name from search_menu.' },
        isAvailable: { type: 'boolean', description: 'true to enable, false to disable.' },
      },
    },
    allowed: (a) => hasFeature(a, 'menu') && hasPerm(a, PermissionKey.EDIT_MENU),
    execute: async (repo, actor, args, effects) => {
      const name = cleanText(args.itemName, 160);
      const avail = Boolean(args.isAvailable);
      const matches = await repo.query(
        `SELECT id, name, is_available FROM items
         WHERE tenant_id=$1 AND outlet_id=$2 AND deleted_at IS NULL AND lower(name)=lower($3) LIMIT 2`,
        [actor.tenantId, actor.outletId, name],
      );
      if (matches.length !== 1) {
        return { error: 'Ask for one exact unique menu item name. Call search_menu first if unsure.' };
      }
      const item = matches[0];
      if (Boolean(item.is_available) === avail) {
        return { alreadyInState: true, name: item.name, isAvailable: avail };
      }
      effects.intent = 'menu';
      effects.proposal = { id: item.id, name: item.name, isAvailable: avail, outletId: actor.outletId };
      return {
        status: 'AWAITING_USER_CONFIRMATION',
        name: item.name,
        targetAvailability: avail ? 'available' : 'unavailable',
        note: 'No change made yet. Tell the user to click Enable item / Disable item below to confirm.',
      };
    },
  },

  {
    name: 'get_inventory_status',
    description: 'Get live ingredient stock balances, low-stock alerts (at or below reorder level), unit costs, and estimated reorder amounts.',
    parameters: {
      type: 'object',
      properties: {
        lowOnly: { type: 'boolean', description: 'If true, only return ingredients at or below reorder level.' },
        query: { type: 'string', description: 'Optional ingredient name filter.' },
      },
    },
    allowed: (a) => hasFeature(a, 'inventory') && hasPerm(a, PermissionKey.MANAGE_STOCK, PermissionKey.VIEW_REPORTS),
    execute: async (repo, actor, args, effects) => {
      effects.intent = 'stock';
      const q = cleanSearch(args.query);
      const rows = await repo.query(
        `SELECT i.name, i.unit, i.reorder_level, i.cost_per_unit_paise,
                coalesce(sum(m.delta_qty),0) AS balance, count(m.id)::int AS movements
         FROM ingredients i
         LEFT JOIN stock_movements m ON m.ingredient_id=i.id AND m.tenant_id=i.tenant_id AND m.outlet_id=i.outlet_id
         WHERE i.tenant_id=$1 AND i.outlet_id=$2 AND i.is_active
           AND ($3 = '' OR lower(i.name) LIKE '%' || lower($3) || '%')
         GROUP BY i.id
         HAVING ($4::boolean = false OR coalesce(sum(m.delta_qty),0) <= i.reorder_level)
         ORDER BY (coalesce(sum(m.delta_qty),0) - i.reorder_level) ASC, i.name
         LIMIT 30`,
        [actor.tenantId, actor.outletId, q, Boolean(args.lowOnly)],
      );
      return {
        count: rows.length,
        ingredients: rows.map((i: any) => {
          const bal = Number(i.balance);
          const reorder = Number(i.reorder_level);
          const need = Number(Math.max(0, reorder - bal).toFixed(4));
          const cost = num(i.cost_per_unit_paise);
          return {
            name: i.name,
            balance: bal,
            reorderLevel: reorder,
            unit: i.unit,
            lowStock: bal <= reorder,
            uncounted: num(i.movements) === 0,
            ...(need > 0 ? { suggestedOrderQty: need, approxCostExclTax: cost ? money(Math.round(need * cost)) : 'unknown' } : {}),
          };
        }),
      };
    },
  },

  {
    name: 'get_recipe_details',
    description: 'Fetch saved recipe ingredients, quantities, and estimated per-portion food cost vs selling price for a dish.',
    parameters: {
      type: 'object',
      required: ['dishName'],
      properties: { dishName: { type: 'string' } },
    },
    allowed: (a) => hasFeature(a, 'inventory') && hasPerm(a, PermissionKey.MANAGE_STOCK, PermissionKey.VIEW_REPORTS),
    execute: async (repo, actor, args, effects) => {
      effects.intent = 'recipe';
      const name = cleanSearch(args.dishName);
      const list = await repo.query(
        `SELECT m.name, m.base_price_paise, m.discounted_price_paise, r.portion_size, r.instructions, r.items
         FROM items m
         LEFT JOIN recipes r ON r.item_id=m.id AND r.tenant_id=m.tenant_id AND r.outlet_id=m.outlet_id
         WHERE m.tenant_id=$1 AND m.outlet_id=$2 AND m.deleted_at IS NULL
           AND lower(m.name) LIKE '%' || lower($3) || '%'
         LIMIT 3`,
        [actor.tenantId, actor.outletId, name],
      );
      if (!list.length || !list[0].items?.length) {
        return { found: false, message: 'No saved recipe matched that dish name in Inventory.' };
      }
      const dish = list[0];
      const lines = await repo.query(
        `SELECT i.name, i.unit, i.cost_per_unit_paise, l.qty
         FROM jsonb_to_recordset($3::jsonb) AS l(id uuid, qty numeric)
         LEFT JOIN ingredients i ON i.id=l.id AND i.tenant_id=$1 AND i.outlet_id=$2
         LIMIT 50`,
        [actor.tenantId, actor.outletId, JSON.stringify(dish.items.map((x: any) => ({ id: x.ingredientId, qty: x.quantity })))],
      );
      let costPaise = 0;
      const ingredients = lines.map((l: any) => {
        const lineCost = l.cost_per_unit_paise ? Math.round(Number(l.qty) * num(l.cost_per_unit_paise)) : 0;
        costPaise += lineCost;
        return { name: l.name || 'Archived', qty: Number(l.qty), unit: l.unit || '', cost: l.cost_per_unit_paise ? money(lineCost) : 'unknown' };
      });
      const sellPaise = num(dish.discounted_price_paise ?? dish.base_price_paise);
      return {
        dish: dish.name,
        portionSize: dish.portion_size || null,
        sellingPrice: money(sellPaise),
        estimatedRecipeCost: money(costPaise),
        ...(sellPaise > 0 && costPaise > 0 ? { foodCostPercent: ((costPaise * 100) / sellPaise).toFixed(1) + '%' } : {}),
        instructions: dish.instructions || null,
        ingredients,
      };
    },
  },

  {
    name: 'get_suppliers_and_purchase_orders',
    description: 'List suppliers and recent purchase orders in Inventory.',
    parameters: { type: 'object', properties: {} },
    allowed: (a) => hasFeature(a, 'inventory') && hasPerm(a, PermissionKey.MANAGE_STOCK),
    execute: async (repo, actor) => {
      const suppliers = await repo.query(
        `SELECT name, phone FROM suppliers WHERE tenant_id=$1 AND outlet_id=$2 ORDER BY name LIMIT 20`,
        [actor.tenantId, actor.outletId],
      );
      const pos = await repo.query(
        `SELECT po.po_number, po.status, po.total_paise, s.name AS supplier_name, po.created_at
         FROM purchase_orders po
         LEFT JOIN suppliers s ON s.id=po.supplier_id AND s.tenant_id=po.tenant_id
         WHERE po.tenant_id=$1 AND po.outlet_id=$2 ORDER BY po.created_at DESC LIMIT 10`,
        [actor.tenantId, actor.outletId],
      );
      return {
        suppliers,
        recentPurchaseOrders: pos.map((p: any) => ({
          poNumber: p.po_number,
          supplier: p.supplier_name || 'Unknown',
          status: p.status,
          total: money(num(p.total_paise)),
        })),
      };
    },
  },

  {
    name: 'get_bookings_and_waitlist',
    description: 'Get upcoming table reservations and active guest waitlist entries.',
    parameters: { type: 'object', properties: {} },
    allowed: (a) => hasFeature(a, 'bookings') && hasPerm(a, PermissionKey.MANAGE_BOOKINGS, PermissionKey.VIEW_REPORTS),
    execute: async (repo, actor, _args, effects, now) => {
      effects.intent = 'bookings';
      const reservations = await repo.query(
        `SELECT r.guest_name, r.party_size, r.reserved_at, r.status, r.occasion, t.code AS table_code
         FROM reservations r
         LEFT JOIN tables t ON t.id=r.table_id AND t.tenant_id=r.tenant_id
         WHERE r.tenant_id=$1 AND r.outlet_id=$2
           AND r.status NOT IN ('cancelled','no_show','completed')
           AND r.reserved_at >= $3::timestamptz - interval '2 hours'
         ORDER BY r.reserved_at ASC LIMIT 20`,
        [actor.tenantId, actor.outletId, now],
      );
      const waitlist = await repo.query(
        `SELECT w.token, w.guest_name, w.party_size, w.status, w.estimated_wait_minutes, t.code AS assigned_table
         FROM waitlist_entries w
         LEFT JOIN tables t ON t.id=w.assigned_table_id AND t.tenant_id=w.tenant_id
         WHERE w.tenant_id=$1 AND w.outlet_id=$2 AND w.status IN ('waiting','notified')
         ORDER BY w.created_at ASC LIMIT 20`,
        [actor.tenantId, actor.outletId],
      );
      return {
        upcomingReservations: reservations.map((r: any) => ({
          guest: r.guest_name,
          partySize: r.party_size,
          timeIst: new Date(r.reserved_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
          status: r.status,
          table: r.table_code || 'Unassigned',
          occasion: r.occasion || undefined,
        })),
        activeWaitlist: waitlist.map((w: any) => ({
          token: w.token,
          guest: w.guest_name,
          partySize: w.party_size,
          status: w.status,
          waitMins: w.estimated_wait_minutes,
          assignedTable: w.assigned_table || undefined,
        })),
      };
    },
  },

  {
    name: 'get_customers_summary',
    description: 'Get CRM customer stats, search customers by name, or list top VIP customers by lifetime spend.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional customer name filter.' },
      },
    },
    allowed: (a) => hasFeature(a, 'loyalty') && hasPerm(a, PermissionKey.VIEW_REPORTS),
    execute: async (repo, actor, args) => {
      const q = cleanSearch(args.query);
      const [stats] = await repo.query(
        `SELECT count(*)::int AS total_customers, coalesce(sum(lifetime_spend_paise),0)::bigint AS total_ltv_paise
         FROM customers WHERE tenant_id=$1 AND outlet_id=$2`,
        [actor.tenantId, actor.outletId],
      );
      const list = await repo.query(
        `SELECT name, tier, total_visits, lifetime_spend_paise, birthday, anniversary
         FROM customers WHERE tenant_id=$1 AND outlet_id=$2
           AND ($3 = '' OR lower(name) LIKE '%' || lower($3) || '%')
         ORDER BY lifetime_spend_paise DESC LIMIT 10`,
        [actor.tenantId, actor.outletId, q],
      );
      return {
        totalCustomers: num(stats.total_customers),
        combinedLifetimeSpend: money(num(stats.total_ltv_paise)),
        customers: list.map((c: any) => ({
          name: c.name,
          tier: c.tier,
          visits: c.total_visits,
          lifetimeSpend: money(num(c.lifetime_spend_paise)),
          birthday: c.birthday || undefined,
          anniversary: c.anniversary || undefined,
        })),
      };
    },
  },

  {
    name: 'get_offers_and_campaigns',
    description: 'List active coupons, redemptions, and recent marketing campaigns.',
    parameters: { type: 'object', properties: {} },
    allowed: (a) => hasFeature(a, 'adstudio') && hasPerm(a, PermissionKey.VIEW_REPORTS),
    execute: async (repo, actor) => {
      const coupons = await repo.query(
        `SELECT code, discount_type, discount_value, min_bill_paise, used_count, usage_limit, is_active, expires_at
         FROM coupons WHERE tenant_id=$1 AND outlet_id=$2 ORDER BY is_active DESC, created_at DESC LIMIT 15`,
        [actor.tenantId, actor.outletId],
      );
      const campaigns = await repo.query(
        `SELECT name, channel, segment, status, sent_count, created_at
         FROM campaigns WHERE tenant_id=$1 AND outlet_id=$2 ORDER BY created_at DESC LIMIT 10`,
        [actor.tenantId, actor.outletId],
      );
      return {
        coupons: coupons.map((c: any) => ({
          code: c.code,
          discount: c.discount_type === 'percent' ? `${c.discount_value}%` : money(num(c.discount_value)),
          minBill: money(num(c.min_bill_paise)),
          used: `${c.used_count}/${c.usage_limit}`,
          active: Boolean(c.is_active),
          expiresAt: c.expires_at ? new Date(c.expires_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) : null,
        })),
        campaigns: campaigns.map((c: any) => ({
          name: c.name,
          channel: c.channel,
          segment: c.segment,
          status: c.status,
          sent: c.sent_count,
        })),
      };
    },
  },

  {
    name: 'get_staff_and_tasks',
    description: 'Get active staff list (name and role), pending/completed staff tasks, and open cash shift/drawer status.',
    parameters: { type: 'object', properties: {} },
    allowed: (a) => hasFeature(a, 'staff', 'accounting', 'inventory', 'reports') && hasPerm(a, PermissionKey.VIEW_REPORTS, PermissionKey.MANAGE_STAFF),
    execute: async (repo, actor) => {
      const staff = hasFeature(actor, 'staff') && hasPerm(actor, PermissionKey.MANAGE_STAFF)
        ? await repo.query(
            `SELECT u.name, r.name AS role, u.is_active
             FROM users u JOIN roles r ON r.id=u.role_id
             WHERE u.tenant_id=$1 AND u.outlet_id=$2 ORDER BY u.is_active DESC, r.name, u.name LIMIT 30`,
            [actor.tenantId, actor.outletId],
          )
        : [];
      const tasks = hasFeature(actor, 'staff') && hasPerm(actor, PermissionKey.MANAGE_STAFF)
        ? await repo.query(
            `SELECT title, checklist_type, due_time, is_completed
             FROM staff_tasks WHERE tenant_id=$1 AND outlet_id=$2
             ORDER BY is_completed ASC, created_at DESC LIMIT 20`,
            [actor.tenantId, actor.outletId],
          )
        : [];
      const shifts = await repo.query(
        `SELECT status, opening_paise, cash_sales_paise, expected_paise, actual_paise, variance_paise, opened_at, closed_at
         FROM cash_shifts WHERE tenant_id=$1 AND outlet_id=$2 ORDER BY opened_at DESC LIMIT 3`,
        [actor.tenantId, actor.outletId],
      ).catch(() => []);
      return {
        staff: staff.map((s: any) => ({ name: s.name, role: s.role, active: Boolean(s.is_active) })),
        tasks: tasks.map((t: any) => ({ title: t.title, type: t.checklist_type, due: t.due_time, completed: Boolean(t.is_completed) })),
        recentCashShifts: shifts.map((s: any) => ({
          status: s.status,
          opening: money(num(s.opening_paise)),
          cashSales: money(num(s.cash_sales_paise)),
          expected: money(num(s.expected_paise)),
          actual: s.actual_paise != null ? money(num(s.actual_paise)) : null,
          variance: s.variance_paise != null ? money(num(s.variance_paise)) : null,
          openedAtIst: new Date(s.opened_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
        })),
      };
    },
  },
];

export function allowedToolsFor(actor: AuthenticatedUser): ToolSpec[] {
  return HOTEL_AI_TOOLS.filter((t) => t.allowed(actor));
}
