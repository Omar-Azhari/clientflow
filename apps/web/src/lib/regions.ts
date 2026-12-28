/** Currencies offered at sign-up and in settings, with a sensible starting tax setup for each. */
export const CURRENCIES: [
  code: string,
  label: string,
  taxLabel: string,
  taxRateBps: number,
  taxMode: 'inclusive' | 'exclusive',
][] = [
  ['AUD', 'Australian dollar', 'GST', 1000, 'inclusive'],
  ['NZD', 'New Zealand dollar', 'GST', 1500, 'inclusive'],
  ['GBP', 'Pound sterling', 'VAT', 2000, 'inclusive'],
  ['EUR', 'Euro', 'VAT', 2000, 'inclusive'],
  ['USD', 'US dollar', 'Sales tax', 0, 'exclusive'],
  ['CAD', 'Canadian dollar', 'GST', 500, 'exclusive'],
];

/** IANA zones known to this browser (falls back to UTC on very old engines). */
export function timeZones(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf('timeZone');
  } catch {
    return ['UTC'];
  }
}

export function guessZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}
