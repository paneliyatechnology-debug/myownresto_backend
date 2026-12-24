import {
  assertOrderTransition,
  calculateOrderTotals,
  splitBillByItems,
  splitBillByPerson,
} from './order-math.util';

describe('order-math.util (state machine, tax & split math)', () => {
  it('enforces valid order state machine transitions', () => {
    expect(() => assertOrderTransition('open', 'kot_sent')).not.toThrow();
    expect(() => assertOrderTransition('kot_sent', 'billed')).not.toThrow();
    expect(() => assertOrderTransition('billed', 'settled')).not.toThrow();
    expect(() => assertOrderTransition('settled', 'void')).toThrow();
    expect(() => assertOrderTransition('void', 'billed')).toThrow();
  });

  it('calculates order totals with percent discount, GST, and round-off', () => {
    // 2 x ₹200.00 = ₹400.00 (40000 paise), 10% discount => 36000 paise
    // 5% exclusive GST on 36000 => 1800 paise => total 37800 paise
    const res = calculateOrderTotals(
      [{ unitPricePaise: 20000, quantity: 2, gstRate: 5, gstMode: 'exclusive' }],
      'percent',
      10,
      0,
    );

    expect(res.subtotalPaise).toBe(40000);
    expect(res.discountPaise).toBe(4000);
    expect(res.gstPaise).toBe(1800);
    expect(res.cgstPaise + res.sgstPaise).toBe(1800);
    expect(res.totalPaise).toBe(37800);
  });

  it('splits bill by person with exact paise conservation', () => {
    // ₹100.01 (10001 paise) split 3 ways => [3334, 3334, 3333]
    const shares = splitBillByPerson(10001, 3);
    expect(shares).toEqual([3334, 3334, 3333]);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(10001);
  });

  it('splits bill by selected items', () => {
    const res = splitBillByItems(
      [
        { id: 'a', totalPaise: 25000 },
        { id: 'b', totalPaise: 15000 },
        { id: 'c', totalPaise: 10000 },
      ],
      ['a', 'c'],
    );
    expect(res).toEqual({ selectedTotalPaise: 35000, remainingTotalPaise: 15000 });
  });
});
