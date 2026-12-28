import { describe, expect, it } from 'vitest';
import {
  allocateProportionally,
  calculateDocument,
  CalculationError,
  divRound,
  splitInstalments,
  type CalcInput,
} from '../src';

const gstInclusive = { label: 'GST', rateBps: 1000, mode: 'inclusive' as const };
const gstExclusive = { label: 'GST', rateBps: 1500, mode: 'exclusive' as const };

function base(overrides: Partial<CalcInput> = {}): CalcInput {
  return {
    lines: [{ quantityX100: 100, unitPriceMinor: 240_000, taxable: true }],
    discount: { type: 'none' },
    deposit: { type: 'percent', bps: 3000 },
    tax: gstInclusive,
    rounding: 'half_up',
    ...overrides,
  };
}

describe('divRound', () => {
  it('rounds half up away from zero', () => {
    expect(divRound(5n, 2n, 'half_up')).toBe(3n);
    expect(divRound(-5n, 2n, 'half_up')).toBe(-3n);
    expect(divRound(4n, 3n, 'half_up')).toBe(1n);
  });
  it('rounds half to even', () => {
    expect(divRound(5n, 2n, 'half_even')).toBe(2n);
    expect(divRound(7n, 2n, 'half_even')).toBe(4n);
    expect(divRound(-5n, 2n, 'half_even')).toBe(-2n);
  });
  it('rejects division by zero', () => {
    expect(() => divRound(1n, 0n, 'half_up')).toThrow(RangeError);
  });
});

describe('allocateProportionally', () => {
  it('always sums to the total', () => {
    const parts = allocateProportionally(100n, [1n, 1n, 1n]);
    expect(parts.reduce((a, b) => a + b, 0n)).toBe(100n);
    expect(parts).toEqual([34n, 33n, 33n]);
  });
  it('handles zero weights', () => {
    expect(allocateProportionally(10n, [0n, 0n])).toEqual([10n, 0n]);
  });
});

describe('calculateDocument: golden wedding quote (AUD, GST inclusive)', () => {
  it('produces the $2,400 quote with GST and a 30% deposit', () => {
    const result = calculateDocument(base());
    expect(result.subtotalMinor).toBe(240_000);
    expect(result.totalMinor).toBe(240_000);
    // 2400 × 10/110 = 218.1818… → 218.18
    expect(result.taxMinor).toBe(21_818);
    expect(result.depositMinor).toBe(72_000);
    expect(result.balanceMinor).toBe(168_000);
    expect(result.rules).toMatchObject({ taxMode: 'inclusive', taxRateBps: 1000, rounding: 'half_up' });
  });

  it('splits tax between deposit and balance invoices exactly', () => {
    const result = calculateDocument(base());
    const parts = splitInstalments(result.totalMinor, result.taxMinor, [
      result.depositMinor,
      result.balanceMinor,
    ]);
    expect(parts[0]).toEqual({ amountMinor: 72_000, taxMinor: 6_545 });
    expect(parts[1]).toEqual({ amountMinor: 168_000, taxMinor: 15_273 });
    expect(parts.reduce((a, p) => a + p.taxMinor, 0)).toBe(result.taxMinor);
  });
});

describe('calculateDocument: exclusive tax and discounts', () => {
  it('adds tax on the discounted taxable base only', () => {
    const result = calculateDocument(
      base({
        tax: gstExclusive,
        lines: [
          { quantityX100: 100, unitPriceMinor: 180_000, taxable: true },
          { quantityX100: 250, unitPriceMinor: 12_000, taxable: true }, // 2.5 hours × $120
          { quantityX100: 100, unitPriceMinor: 15_000, taxable: false }, // venue permit pass-through
        ],
        discount: { type: 'percent', bps: 1000 },
        deposit: { type: 'fixed', amountMinor: 50_000 },
      }),
    );
    expect(result.subtotalMinor).toBe(225_000);
    expect(result.discountMinor).toBe(22_500);
    expect(result.lines.map((l) => l.discountMinor)).toEqual([18_000, 3_000, 1_500]);
    expect(result.netMinor).toBe(202_500);
    expect(result.taxableBaseMinor).toBe(189_000);
    expect(result.taxMinor).toBe(28_350);
    expect(result.totalMinor).toBe(230_850);
    expect(result.depositMinor).toBe(50_000);
    expect(result.balanceMinor).toBe(180_850);
  });

  it('allocates an awkward fixed discount without losing a cent', () => {
    const result = calculateDocument(
      base({
        tax: gstExclusive,
        lines: [
          { quantityX100: 100, unitPriceMinor: 333, taxable: true },
          { quantityX100: 100, unitPriceMinor: 333, taxable: false },
          { quantityX100: 100, unitPriceMinor: 334, taxable: true },
        ],
        discount: { type: 'fixed', amountMinor: 100 },
        deposit: { type: 'none' },
      }),
    );
    const allocated = result.lines.reduce((a, l) => a + l.discountMinor, 0);
    expect(allocated).toBe(100);
    expect(result.netMinor).toBe(900);
    expect(result.lines.reduce((a, l) => a + l.netMinor, 0)).toBe(900);
  });

  it('rounds fractional line totals per the selected mode', () => {
    // 0.5 × $0.05 = 2.5 cents
    const line = [{ quantityX100: 50, unitPriceMinor: 5, taxable: false }];
    const up = calculateDocument(base({ lines: line, deposit: { type: 'none' }, rounding: 'half_up' }));
    const even = calculateDocument(base({ lines: line, deposit: { type: 'none' }, rounding: 'half_even' }));
    expect(up.subtotalMinor).toBe(3);
    expect(even.subtotalMinor).toBe(2);
  });

  it('rounds tax half-even when configured', () => {
    // taxable base 1.50 at 15% exclusive = 22.5 cents
    const result = calculateDocument(
      base({
        tax: gstExclusive,
        rounding: 'half_even',
        lines: [{ quantityX100: 100, unitPriceMinor: 150, taxable: true }],
        deposit: { type: 'none' },
      }),
    );
    expect(result.taxMinor).toBe(22);
  });
});

describe('calculateDocument: validation', () => {
  it('rejects a discount larger than the subtotal', () => {
    expect(() => calculateDocument(base({ discount: { type: 'fixed', amountMinor: 999_999 } }))).toThrow(
      CalculationError,
    );
  });
  it('rejects a deposit larger than the total', () => {
    expect(() => calculateDocument(base({ deposit: { type: 'fixed', amountMinor: 240_001 } }))).toThrow(
      /Deposit cannot be larger/,
    );
  });
  it('rejects fractional or negative inputs', () => {
    expect(() =>
      calculateDocument(base({ lines: [{ quantityX100: 1.5, unitPriceMinor: 100, taxable: true }] })),
    ).toThrow(/quantity/);
    expect(() =>
      calculateDocument(base({ lines: [{ quantityX100: 100, unitPriceMinor: -1, taxable: true }] })),
    ).toThrow(/unit price/);
  });
  it('allows an empty document (draft with no lines yet)', () => {
    const result = calculateDocument(base({ lines: [] }));
    expect(result.totalMinor).toBe(0);
    expect(result.depositMinor).toBe(0);
  });
});

describe('splitInstalments', () => {
  it('refuses parts that do not add up', () => {
    expect(() => splitInstalments(1000, 100, [500, 400])).toThrow(CalculationError);
  });
});
