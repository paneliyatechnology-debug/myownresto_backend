import {
  assertGstRate,
  assertPaise,
  calculateItemGst,
  roundOffToNearestRupee,
} from './money.util';

describe('money.util (paise & GST math)', () => {
  it('rejects non-integer or negative paise', () => {
    expect(() => assertPaise(10.5)).toThrow();
    expect(() => assertPaise(-1)).toThrow();
    expect(assertPaise(0)).toBe(0);
    expect(assertPaise(25000)).toBe(25000);
  });

  it('rejects invalid GST rates', () => {
    expect(() => assertGstRate(10)).toThrow();
    expect(assertGstRate(5)).toBe(5);
    expect(assertGstRate(18)).toBe(18);
  });

  it('calculates exclusive 5% GST accurately in paise', () => {
    // 2 x ₹250.00 = ₹500.00 (50000 paise), 5% GST = ₹25.00 (2500 paise)
    const res = calculateItemGst(25000, 2, 5, 'exclusive');
    expect(res.basePaise).toBe(50000);
    expect(res.gstPaise).toBe(2500);
    expect(res.cgstPaise).toBe(1250);
    expect(res.sgstPaise).toBe(1250);
    expect(res.totalPaise).toBe(52500);
  });

  it('calculates inclusive 18% GST accurately in paise', () => {
    // ₹118.00 (11800 paise) inclusive of 18% GST => base 10000, gst 1800
    const res = calculateItemGst(11800, 1, 18, 'inclusive');
    expect(res.basePaise).toBe(10000);
    expect(res.gstPaise).toBe(1800);
    expect(res.cgstPaise).toBe(900);
    expect(res.sgstPaise).toBe(900);
    expect(res.totalPaise).toBe(11800);
  });

  it('splits odd GST paise cleanly between CGST and SGST', () => {
    // 1 x ₹105.00 (10500 paise) at 5% exclusive => gst = 525 paise (262 + 263)
    const res = calculateItemGst(10500, 1, 5, 'exclusive');
    expect(res.gstPaise).toBe(525);
    expect(res.cgstPaise + res.sgstPaise).toBe(525);
    expect(res.totalPaise).toBe(11025);
  });

  it('applies discount before computing GST', () => {
    // ₹200.00 - ₹50.00 discount = ₹150.00 (15000 paise), 12% exclusive => gst 1800
    const res = calculateItemGst(20000, 1, 12, 'exclusive', 5000);
    expect(res.basePaise).toBe(15000);
    expect(res.gstPaise).toBe(1800);
    expect(res.totalPaise).toBe(16800);
  });

  it('rounds off bill total to nearest rupee', () => {
    expect(roundOffToNearestRupee(12340)).toEqual({
      roundedTotalPaise: 12300,
      roundOffDeltaPaise: -40,
    });
    expect(roundOffToNearestRupee(12360)).toEqual({
      roundedTotalPaise: 12400,
      roundOffDeltaPaise: 40,
    });
  });
});
