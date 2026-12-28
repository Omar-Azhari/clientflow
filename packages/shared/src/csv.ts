/**
 * CSV encoding with spreadsheet formula-injection protection.
 *
 * Cells that a spreadsheet would treat as a formula (leading =, +, -, @, tab or
 * carriage return) are prefixed with a single quote, following the OWASP
 * "CSV Injection" guidance. Numbers we generate ourselves are passed as
 * `number` and are not prefixed, so negative amounts stay numeric.
 */

export type CsvCell = string | number | boolean | null | undefined;

const FORMULA_START = /^[=+\-@\t\r]/;

export function escapeCsvCell(value: CsvCell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  let text = value;
  if (FORMULA_START.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text) || text !== text.trim()) {
    text = `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function toCsv(header: readonly string[], rows: readonly (readonly CsvCell[])[]): string {
  const lines = [header.map(escapeCsvCell).join(',')];
  for (const row of rows) lines.push(row.map(escapeCsvCell).join(','));
  // CRLF per RFC 4180; leading BOM so spreadsheet apps detect UTF-8.
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
