import { formatMoney } from '@clientflow/shared';
import { DateTime } from 'luxon';

/** "Saturday 14 March 2027" in the organisation's zone. */
export function formatDateLong(value: Date | string, zone: string, locale = 'en-AU'): string {
  const dt =
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? DateTime.fromISO(value, { zone })
      : DateTime.fromJSDate(new Date(value)).setZone(zone);
  return dt.setLocale(locale).toFormat('cccc d LLLL yyyy');
}

/** "14 Mar 2027, 2:30 pm AEDT". */
export function formatDateTime(value: Date, zone: string, locale = 'en-AU'): string {
  return DateTime.fromJSDate(value).setZone(zone).setLocale(locale).toFormat('d LLL yyyy, h:mm a ZZZZ');
}

export function money(minor: number, currency: string, locale = 'en-AU'): string {
  return formatMoney(minor, currency, locale);
}

/** Start of the organisation's calendar day containing `instant`, as a UTC Date. */
export function startOfZonedDay(instant: Date, zone: string): Date {
  return DateTime.fromJSDate(instant).setZone(zone).startOf('day').toJSDate();
}

/** A calendar date (YYYY-MM-DD) at a local wall time in a zone, as an instant. */
export function zonedDateAt(date: string, minutes: number, zone: string): Date {
  return DateTime.fromISO(date, { zone }).startOf('day').plus({ minutes }).toJSDate();
}

export function addDays(instant: Date, days: number): Date {
  return new Date(instant.getTime() + days * 86_400_000);
}
