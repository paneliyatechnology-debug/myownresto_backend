/**
 * Valid Indian GST slab rates in percent.
 */
export const VALID_GST_RATES = [0, 5, 12, 18, 28] as const;
export type GstRate = (typeof VALID_GST_RATES)[number];

export type GstMode = 'inclusive' | 'exclusive';

export interface ItemGstResult {
  unitPricePaise: number;
  quantity: number;
  gstRate: GstRate;
  gstMode: GstMode;
  basePaise: number;
  gstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  totalPaise: number;
}

/**
 * Ensures monetary values are non-negative safe integers in paise.
 */
export function assertPaise(amount: number, label = 'amount'): number {
  if (!Number.isInteger(amount) || amount < 0) {
    throw new Error(`${label} must be a non-negative integer in paise`);
  }
  return amount;
}

/**
 * Validates that the GST rate is one of 0, 5, 12, 18, 28.
 */
export function assertGstRate(rate: number): GstRate {
  if (!VALID_GST_RATES.includes(rate as GstRate)) {
    throw new Error(`Invalid GST rate: ${rate}. Allowed: ${VALID_GST_RATES.join(', ')}`);
  }
  return rate as GstRate;
}

/**
 * Calculates per-item GST in integer paise (CGST + SGST split).
 *
 * - Exclusive: gross = unitPricePaise * quantity; gst = round(gross * rate / 100)
 * - Inclusive: total = unitPricePaise * quantity; base = round(total * 100 / (100 + rate)); gst = total - base
 * - CGST = floor(gst / 2), SGST = gst - CGST (guarantees cgst + sgst === gst)
 */
export function calculateItemGst(
  unitPricePaise: number,
  quantity: number,
  gstRate: GstRate,
  gstMode: GstMode,
  discountPaise = 0,
): ItemGstResult {
  assertPaise(unitPricePaise, 'unitPricePaise');
  assertPaise(discountPaise, 'discountPaise');
  assertGstRate(gstRate);

  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new Error('quantity must be a positive integer');
  }

  const lineGross = unitPricePaise * quantity;
  if (discountPaise > lineGross) {
    throw new Error('discountPaise cannot exceed line gross amount');
  }

  const netInput = lineGross - discountPaise;

  let basePaise: number;
  let gstPaise: number;
  let totalPaise: number;

  if (gstMode === 'exclusive') {
    basePaise = netInput;
    gstPaise = Math.round((basePaise * gstRate) / 100);
    totalPaise = basePaise + gstPaise;
  } else {
    totalPaise = netInput;
    basePaise = Math.round((totalPaise * 100) / (100 + gstRate));
    gstPaise = totalPaise - basePaise;
  }

  const cgstPaise = Math.floor(gstPaise / 2);
  const sgstPaise = gstPaise - cgstPaise;

  return {
    unitPricePaise,
    quantity,
    gstRate,
    gstMode,
    basePaise,
    gstPaise,
    cgstPaise,
    sgstPaise,
    totalPaise,
  };
}

/**
 * Rounds a bill total in paise to the nearest rupee (100 paise), returning
 * both the rounded total and the signed round-off delta in paise.
 */
export function roundOffToNearestRupee(totalPaise: number): {
  roundedTotalPaise: number;
  roundOffDeltaPaise: number;
} {
  assertPaise(totalPaise, 'totalPaise');
  const roundedTotalPaise = Math.round(totalPaise / 100) * 100;
  return {
    roundedTotalPaise,
    roundOffDeltaPaise: roundedTotalPaise - totalPaise,
  };
}
