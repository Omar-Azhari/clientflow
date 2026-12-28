/**
 * Money helpers. Amounts are always integers in the currency's minor unit
 * (cents for AUD/NZD/USD). Arithmetic that can produce fractions goes through
 * BigInt and an explicit rounding mode, never through floating point.
 */

export type RoundingMode = 'half_up' | 'half_even';

export const ROUNDING_MODES: readonly RoundingMode[] = ['half_up', 'half_even'];

/**
 * Integer division with explicit rounding.
 * - `half_up`: ties round away from zero (commercial rounding).
 * - `half_even`: ties round to the nearest even integer (banker's rounding).
 */
export function divRound(numerator: bigint, denominator: bigint, mode: RoundingMode): bigint {
  if (denominator === 0n) throw new RangeError('Division by zero');
  let n = numerator;
  let d = denominator;
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const negative = n < 0n;
  const abs = negative ? -n : n;
  const quotient = abs / d;
  const remainder = abs % d;
  const twice = remainder * 2n;
  let result = quotient;
  if (twice > d) {
    result = quotient + 1n;
  } else if (twice === d) {
    if (mode === 'half_up') result = quotient + 1n;
    else result = quotient % 2n === 0n ? quotient : quotient + 1n;
  }
  return negative ? -result : result;
}

/**
 * Split `total` across `weights` proportionally so that the parts always sum
 * exactly to `total`. Uses the largest-remainder method; ties go to the
 * earlier index so the result is deterministic.
 */
export function allocateProportionally(total: bigint, weights: readonly bigint[]): bigint[] {
  if (weights.length === 0) return [];
  if (weights.some((w) => w < 0n)) throw new RangeError('Weights must be non-negative');
  const sum = weights.reduce((a, b) => a + b, 0n);
  if (sum === 0n) {
    // Nothing to weight by: put everything on the first part.
    return weights.map((_, i) => (i === 0 ? total : 0n));
  }
  const sign = total < 0n ? -1n : 1n;
  const absTotal = total * sign;
  const base = weights.map((w) => (absTotal * w) / sum);
  const remainders = weights.map((w, i) => ({ i, r: (absTotal * w) % sum }));
  let leftover = absTotal - base.reduce((a, b) => a + b, 0n);
  remainders.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of remainders) {
    if (leftover === 0n) break;
    base[i] = (base[i] as bigint) + 1n;
    leftover -= 1n;
  }
  return base.map((b) => b * sign);
}

/** Number of minor-unit digits for an ISO 4217 currency, using Intl data. */
export function currencyDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ??
      2
    );
  } catch {
    return 2;
  }
}

/** Format minor units for display. Display only: never feed the result back into arithmetic. */
export function formatMoney(minor: number | bigint, currency: string, locale = 'en-AU'): string {
  const digits = currencyDigits(currency);
  const value = Number(minor) / 10 ** digits;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

/**
 * Parse a user-entered decimal amount ("2,400.50", "2400") into minor units
 * without floating point. Returns null for anything that is not a valid,
 * non-negative amount with at most the currency's number of decimals.
 */
export function parseMoney(input: string, currency: string): number | null {
  const digits = currencyDigits(currency);
  const cleaned = input
    .trim()
    .replace(/[,\s]/g, '')
    .replace(/^[$€£]/, '');
  const pattern = digits === 0 ? /^\d+$/ : new RegExp(`^(\\d+)(?:\\.(\\d{0,${digits}}))?$`);
  const match = pattern.exec(cleaned);
  if (!match) return null;
  const whole = match[1] ?? cleaned;
  const frac = (match[2] ?? '').padEnd(digits, '0');
  const minor = BigInt(whole) * 10n ** BigInt(digits) + (digits ? BigInt(frac || '0') : 0n);
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(minor);
}

/** Minor units to a plain decimal string ("2400.00"), e.g. for CSV export or form fields. */
export function minorToDecimalString(minor: number, currency: string): string {
  const digits = currencyDigits(currency);
  const negative = minor < 0;
  const abs = BigInt(Math.abs(minor));
  if (digits === 0) return `${negative ? '-' : ''}${abs}`;
  const factor = 10n ** BigInt(digits);
  const whole = abs / factor;
  const frac = (abs % factor).toString().padStart(digits, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

/** Quantity is stored as an integer number of hundredths (1.5 hours = 150). */
export function formatQuantity(quantityX100: number): string {
  const whole = Math.trunc(quantityX100 / 100);
  const frac = Math.abs(quantityX100 % 100);
  if (frac === 0) return String(whole);
  return `${whole}.${String(frac).padStart(2, '0').replace(/0$/, '')}`;
}

export function parseQuantity(input: string): number | null {
  const match = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!match) return null;
  const value = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0') || '0');
  return value > 0 ? value : null;
}

/** Basis points (1% = 100 bps) to a display percentage ("10%", "12.5%"). */
export function formatBps(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const frac = bps % 100;
  return frac === 0 ? `${whole}%` : `${whole}.${String(frac).padStart(2, '0').replace(/0$/, '')}%`;
}
