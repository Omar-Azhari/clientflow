import { allocateProportionally, divRound, type RoundingMode } from './money';

/**
 * Document calculation shared by quotes and invoices.
 *
 * Order of operations:
 *   1. line total     = round(quantity × unit price)            (per line)
 *   2. subtotal       = Σ line totals
 *   3. discount       = percent of subtotal (rounded) or a fixed amount ≤ subtotal
 *   4. discount is allocated to lines proportionally (largest remainder) so the
 *      taxable/non-taxable split stays exact
 *   5. tax            = computed once on the discounted taxable base
 *        exclusive:  tax = round(base × rate)              total = net + tax
 *        inclusive:  tax = round(base × rate / (1 + rate))  total = net
 *   6. deposit        = percent of total (rounded) or a fixed amount ≤ total
 *      balance        = total − deposit
 *
 * The same `rules` object is persisted with every saved document so a total can
 * always be explained later, even if organisation settings change.
 */

export type TaxMode = 'exclusive' | 'inclusive';

export interface TaxConfig {
  label: string;
  rateBps: number;
  mode: TaxMode;
}

export interface CalcLineInput {
  quantityX100: number;
  unitPriceMinor: number;
  taxable: boolean;
}

export type DiscountInput =
  { type: 'none' } | { type: 'percent'; bps: number } | { type: 'fixed'; amountMinor: number };

export type DepositInput =
  { type: 'none' } | { type: 'percent'; bps: number } | { type: 'fixed'; amountMinor: number };

export interface CalcInput {
  lines: readonly CalcLineInput[];
  discount: DiscountInput;
  deposit: DepositInput;
  tax: TaxConfig;
  rounding: RoundingMode;
}

export interface CalcLineResult {
  lineTotalMinor: number;
  discountMinor: number;
  netMinor: number;
}

export interface CalcRules {
  version: 1;
  taxLabel: string;
  taxRateBps: number;
  taxMode: TaxMode;
  rounding: RoundingMode;
  discountAllocation: 'proportional_largest_remainder';
  taxBasis: 'document';
}

export interface CalcResult {
  lines: CalcLineResult[];
  subtotalMinor: number;
  discountMinor: number;
  netMinor: number;
  taxableBaseMinor: number;
  taxMinor: number;
  totalMinor: number;
  depositMinor: number;
  balanceMinor: number;
  rules: CalcRules;
}

export class CalculationError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'CalculationError';
  }
}

const MAX_AMOUNT = 10_000_000_000n; // 100 million in major units: a sanity bound, not a business rule.

function assertInt(value: number, field: string, min = 0): void {
  if (!Number.isInteger(value) || value < min) {
    throw new CalculationError('INVALID_NUMBER', `${field} must be an integer ≥ ${min}`);
  }
}

export function calculateDocument(input: CalcInput): CalcResult {
  const { tax, rounding } = input;
  assertInt(tax.rateBps, 'Tax rate');
  if (tax.rateBps > 10_000) throw new CalculationError('INVALID_TAX', 'Tax rate cannot exceed 100%');

  const lineTotals = input.lines.map((line, index) => {
    assertInt(line.quantityX100, `Line ${index + 1} quantity`, 1);
    assertInt(line.unitPriceMinor, `Line ${index + 1} unit price`);
    return divRound(BigInt(line.quantityX100) * BigInt(line.unitPriceMinor), 100n, rounding);
  });
  const subtotal = lineTotals.reduce((a, b) => a + b, 0n);
  if (subtotal > MAX_AMOUNT) throw new CalculationError('AMOUNT_TOO_LARGE', 'Document total is too large');

  let discount = 0n;
  switch (input.discount.type) {
    case 'none':
      break;
    case 'percent':
      assertInt(input.discount.bps, 'Discount percent');
      if (input.discount.bps > 10_000)
        throw new CalculationError('INVALID_DISCOUNT', 'Discount cannot exceed 100%');
      discount = divRound(subtotal * BigInt(input.discount.bps), 10_000n, rounding);
      break;
    case 'fixed':
      assertInt(input.discount.amountMinor, 'Discount amount');
      discount = BigInt(input.discount.amountMinor);
      if (discount > subtotal) {
        throw new CalculationError('INVALID_DISCOUNT', 'Discount cannot be larger than the subtotal');
      }
      break;
  }

  const discountParts = allocateProportionally(discount, lineTotals);
  const nets = lineTotals.map((total, i) => total - (discountParts[i] as bigint));
  const net = subtotal - discount;
  const taxableBase = nets.reduce((acc, value, i) => (input.lines[i]?.taxable ? acc + value : acc), 0n);

  const rate = BigInt(tax.rateBps);
  let taxAmount: bigint;
  let total: bigint;
  if (tax.mode === 'exclusive') {
    taxAmount = divRound(taxableBase * rate, 10_000n, rounding);
    total = net + taxAmount;
  } else {
    taxAmount = divRound(taxableBase * rate, 10_000n + rate, rounding);
    total = net;
  }

  let deposit = 0n;
  switch (input.deposit.type) {
    case 'none':
      break;
    case 'percent':
      assertInt(input.deposit.bps, 'Deposit percent');
      if (input.deposit.bps > 10_000)
        throw new CalculationError('INVALID_DEPOSIT', 'Deposit cannot exceed 100%');
      deposit = divRound(total * BigInt(input.deposit.bps), 10_000n, rounding);
      break;
    case 'fixed':
      assertInt(input.deposit.amountMinor, 'Deposit amount');
      deposit = BigInt(input.deposit.amountMinor);
      if (deposit > total)
        throw new CalculationError('INVALID_DEPOSIT', 'Deposit cannot be larger than the total');
      break;
  }

  return {
    lines: lineTotals.map((lineTotal, i) => ({
      lineTotalMinor: Number(lineTotal),
      discountMinor: Number(discountParts[i]),
      netMinor: Number(nets[i]),
    })),
    subtotalMinor: Number(subtotal),
    discountMinor: Number(discount),
    netMinor: Number(net),
    taxableBaseMinor: Number(taxableBase),
    taxMinor: Number(taxAmount),
    totalMinor: Number(total),
    depositMinor: Number(deposit),
    balanceMinor: Number(total - deposit),
    rules: {
      version: 1,
      taxLabel: tax.label,
      taxRateBps: tax.rateBps,
      taxMode: tax.mode,
      rounding,
      discountAllocation: 'proportional_largest_remainder',
      taxBasis: 'document',
    },
  };
}

/**
 * Split a document's total and tax into instalments (e.g. deposit + balance)
 * so that each instalment's tax is proportional and the parts sum exactly.
 */
export function splitInstalments(
  totalMinor: number,
  taxMinor: number,
  amounts: readonly number[],
): { amountMinor: number; taxMinor: number }[] {
  const sum = amounts.reduce((a, b) => a + b, 0);
  if (sum !== totalMinor) throw new CalculationError('INVALID_SPLIT', 'Instalments must add up to the total');
  const taxes = allocateProportionally(
    BigInt(taxMinor),
    amounts.map((a) => BigInt(a)),
  );
  return amounts.map((amount, i) => ({ amountMinor: amount, taxMinor: Number(taxes[i]) }));
}
