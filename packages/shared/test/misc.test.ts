import { describe, expect, it } from 'vitest';
import {
  canMoveEnquiry,
  canTransitionAttempt,
  effectiveQuoteStatus,
  escapeCsvCell,
  formatMoney,
  formatQuantity,
  invoiceDisplayStatus,
  minorToDecimalString,
  parseMoney,
  parseQuantity,
  renderTemplate,
  textToHtml,
  toCsv,
} from '../src';

describe('money parsing and formatting', () => {
  it('parses decimal strings without floating point', () => {
    expect(parseMoney('2,400.50', 'AUD')).toBe(240_050);
    expect(parseMoney('0.1', 'AUD')).toBe(10);
    expect(parseMoney('19.999', 'AUD')).toBeNull();
    expect(parseMoney('-5', 'AUD')).toBeNull();
    expect(parseMoney('1500', 'JPY')).toBe(1500);
  });
  it('formats minor units', () => {
    expect(formatMoney(240_000, 'AUD')).toBe('$2,400.00');
    expect(minorToDecimalString(21_818, 'AUD')).toBe('218.18');
    expect(minorToDecimalString(-5, 'AUD')).toBe('-0.05');
  });
  it('handles quantities in hundredths', () => {
    expect(parseQuantity('2.5')).toBe(250);
    expect(parseQuantity('0')).toBeNull();
    expect(formatQuantity(250)).toBe('2.5');
    expect(formatQuantity(100)).toBe('1');
    expect(formatQuantity(125)).toBe('1.25');
  });
});

describe('state rules', () => {
  it('keeps Booked and Completed system-only', () => {
    expect(canMoveEnquiry('new', 'contacted')).toBe(true);
    expect(canMoveEnquiry('quoted', 'booked')).toBe(false);
    expect(canMoveEnquiry('booked', 'completed')).toBe(false);
    expect(canMoveEnquiry('lost', 'new')).toBe(true);
  });
  it('treats a sent quote past expiry as expired', () => {
    const now = new Date('2026-06-01T00:00:00Z');
    expect(effectiveQuoteStatus('sent', '2026-05-31T23:59:59Z', now)).toBe('expired');
    expect(effectiveQuoteStatus('sent', '2026-06-02T00:00:00Z', now)).toBe('sent');
    expect(effectiveQuoteStatus('accepted', '2026-05-01T00:00:00Z', now)).toBe('accepted');
  });
  it('derives overdue and part-paid invoice states', () => {
    const now = new Date('2026-06-10T00:00:00Z');
    const inv = {
      status: 'issued' as const,
      totalMinor: 1000,
      amountPaidMinor: 0,
      dueAt: '2026-06-01T00:00:00Z',
    };
    expect(invoiceDisplayStatus(inv, now)).toBe('overdue');
    expect(invoiceDisplayStatus({ ...inv, dueAt: '2026-07-01T00:00:00Z', amountPaidMinor: 200 }, now)).toBe(
      'partially_paid',
    );
    expect(invoiceDisplayStatus({ ...inv, status: 'paid', amountPaidMinor: 1000 }, now)).toBe('paid');
  });
  it('never lets a payment attempt leave succeeded', () => {
    expect(canTransitionAttempt('succeeded', 'failed')).toBe(false);
    expect(canTransitionAttempt('failed', 'succeeded')).toBe(true);
    expect(canTransitionAttempt('pending', 'processing')).toBe(true);
  });
});

describe('csv', () => {
  it('neutralises formula injection and quotes special characters', () => {
    expect(escapeCsvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(escapeCsvCell('+61 400 000 000')).toBe(`'+61 400 000 000`);
    expect(escapeCsvCell('@handle')).toBe(`'@handle`);
    expect(escapeCsvCell('Smith, Jo')).toBe('"Smith, Jo"');
    expect(escapeCsvCell(-12.5)).toBe('-12.5');
    expect(escapeCsvCell(null)).toBe('');
  });
  it('builds CRLF CSV with BOM', () => {
    expect(toCsv(['a', 'b'], [[1, 'x']])).toBe('\uFEFFa,b\r\n1,x\r\n');
  });
});

describe('templates', () => {
  it('replaces only allow-listed placeholders', () => {
    const out = renderTemplate('Hi {{ client_name }}, {{secret}} {{ amount_due }}', {
      client_name: 'Ava',
      amount_due: '$720.00',
    });
    expect(out).toBe('Hi Ava, {{secret}} $720.00');
  });
  it('escapes HTML when converting text bodies', () => {
    expect(textToHtml('<b>x</b>\nhttps://a.test/p')).toBe(
      '<p>&lt;b&gt;x&lt;/b&gt;<br><a href="https://a.test/p">https://a.test/p</a></p>',
    );
  });
});
