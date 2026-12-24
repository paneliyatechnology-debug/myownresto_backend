import {
  assertPaise,
  calculateItemGst,
  GstMode,
  GstRate,
  roundOffToNearestRupee,
} from '../../common/money.util';
import { DiscountType, OrderStatus } from './entities/order.entity';

export interface BillableLineInput {
  id?: string;
  unitPricePaise: number;
  quantity: number;
  gstRate: GstRate;
  gstMode: GstMode;
  isVoided?: boolean;
  itemDiscountPaise?: number;
}

export interface OrderTotalsResult {
  subtotalPaise: number;
  discountPaise: number;
  serviceChargePaise: number;
  gstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  roundOffPaise: number;
  totalPaise: number;
  lineBreakups: Array<{ gstPaise: number; totalPaise: number }>;
}

const VALID_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  open: ['kot_sent', 'billed', 'void'],
  kot_sent: ['kot_sent', 'billed', 'void'],
  billed: ['settled', 'void'],
  settled: [],
  void: [],
};

export function assertOrderTransition(from: OrderStatus, to: OrderStatus): void {
  if (!VALID_TRANSITIONS[from].includes(to)) {
    throw new Error(`Invalid order state transition: ${from} -> ${to}`);
  }
}

/**
 * Computes order-level totals in integer paise with per-item GST,
 * proportional order discount, optional service charge, and rupee round-off.
 */
export function calculateOrderTotals(
  lines: BillableLineInput[],
  discountType: DiscountType,
  discountValue: number,
  serviceChargeRate = 0,
  deliveryChargePaise = 0,
): OrderTotalsResult {
  const activeLines = lines.filter((l) => !l.isVoided && l.quantity > 0);
  const grossList = activeLines.map((l) => {
    assertPaise(l.unitPricePaise, 'unitPricePaise');
    return l.unitPricePaise * l.quantity;
  });

  const itemDiscounts = activeLines.map((line, i) => Math.min(grossList[i], Math.max(0, line.itemDiscountPaise ?? 0)));
  const itemDiscountPaise = itemDiscounts.reduce((sum, n) => sum + n, 0);
  const subtotalPaise = grossList.reduce((sum, g) => sum + g, 0) - itemDiscountPaise;

  let discountPaise = 0;
  if (discountType === 'percent') {
    if (discountValue < 0 || discountValue > 100) {
      throw new Error('Percent discount must be between 0 and 100');
    }
    discountPaise = Math.round((subtotalPaise * discountValue) / 100);
  } else if (discountType === 'flat' || discountType === 'coupon') {
    assertPaise(discountValue, 'discountValue');
    discountPaise = Math.min(discountValue, subtotalPaise);
  }

  let gstPaise = 0;
  let cgstPaise = 0;
  let sgstPaise = 0;
  let postDiscountSum = 0;
  const lineBreakups: Array<{ gstPaise: number; totalPaise: number }> = [];

  let remainingDiscount = discountPaise;
  activeLines.forEach((line, idx) => {
    const gross = grossList[idx] - itemDiscounts[idx];
    let lineDiscount = 0;
    if (subtotalPaise > 0 && discountPaise > 0) {
      lineDiscount =
        idx === activeLines.length - 1
          ? remainingDiscount
          : Math.round((discountPaise * gross) / subtotalPaise);
      lineDiscount = Math.min(lineDiscount, gross, remainingDiscount);
      remainingDiscount -= lineDiscount;
    }

    const gstRes = calculateItemGst(
      line.unitPricePaise,
      line.quantity,
      line.gstRate,
      line.gstMode,
      lineDiscount + itemDiscounts[idx],
    );
    gstPaise += gstRes.gstPaise;
    cgstPaise += gstRes.cgstPaise;
    sgstPaise += gstRes.sgstPaise;
    postDiscountSum += gstRes.totalPaise;
    lineBreakups.push({ gstPaise: gstRes.gstPaise, totalPaise: gstRes.totalPaise });
  });

  const netBeforeService = Math.max(0, subtotalPaise - discountPaise);
  const serviceChargePaise =
    serviceChargeRate > 0 ? Math.round((netBeforeService * serviceChargeRate) / 100) : 0;

  assertPaise(deliveryChargePaise, 'deliveryChargePaise');
  const rawTotal = postDiscountSum + serviceChargePaise + deliveryChargePaise;
  const { roundedTotalPaise, roundOffDeltaPaise } = roundOffToNearestRupee(rawTotal);

  return {
    subtotalPaise: subtotalPaise + itemDiscountPaise,
    discountPaise: discountPaise + itemDiscountPaise,
    serviceChargePaise,
    gstPaise,
    cgstPaise,
    sgstPaise,
    roundOffPaise: roundOffDeltaPaise,
    totalPaise: roundedTotalPaise,
    lineBreakups,
  };
}

/**
 * Splits a bill evenly across `peopleCount` guests in integer paise,
 * distributing remainder paise to the first shares so sum === totalPaise.
 */
export function splitBillByPerson(totalPaise: number, peopleCount: number): number[] {
  assertPaise(totalPaise, 'totalPaise');
  if (!Number.isInteger(peopleCount) || peopleCount <= 0) {
    throw new Error('peopleCount must be a positive integer');
  }
  const base = Math.floor(totalPaise / peopleCount);
  const remainder = totalPaise - base * peopleCount;
  return Array.from({ length: peopleCount }, (_, i) => (i < remainder ? base + 1 : base));
}

/**
 * Splits a bill by selected item IDs, returning the selected items' total in paise.
 */
export function splitBillByItems(
  items: Array<{ id: string; totalPaise: number }>,
  selectedIds: string[],
): { selectedTotalPaise: number; remainingTotalPaise: number } {
  const selectedSet = new Set(selectedIds);
  let selectedTotalPaise = 0;
  let remainingTotalPaise = 0;
  for (const item of items) {
    if (selectedSet.has(item.id)) {
      selectedTotalPaise += item.totalPaise;
    } else {
      remainingTotalPaise += item.totalPaise;
    }
  }
  return { selectedTotalPaise, remainingTotalPaise };
}
