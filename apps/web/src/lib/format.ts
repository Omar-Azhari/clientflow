/**
 * Display formatting. Instants arrive as UTC ISO strings and are always shown
 * in the organisation's timezone (or a booking's own zone when it has one).
 * Calendar dates (event dates) have no zone and are never shifted.
 */
import { formatMoney } from '@clientflow/shared';
import { DateTime } from 'luxon';

export type Instant = string | Date | null | undefined;

export function toDateTime(value: Instant, zone: string): DateTime | null {
  if (!value) return null;
  const dt =
    value instanceof Date
      ? DateTime.fromJSDate(value)
      : DateTime.fromISO(value.includes('T') ? value : value.replace(' ', 'T'), { setZone: false });
  return dt.isValid ? dt.setZone(zone) : null;
}

export function createFormatter(
  zone: string,
  currency: string,
  locale = 'en-AU',
  nowMs: () => number = Date.now,
) {
  const dt = (v: Instant) => toDateTime(v, zone);
  const today = () => DateTime.fromMillis(nowMs()).setZone(zone).startOf('day');
  return {
    zone,
    currency,
    locale,
    money: (minor: number | null | undefined, cur = currency) =>
      minor === null || minor === undefined ? '—' : formatMoney(minor, cur, locale),
    /** "Sat 6 Feb 2027" */
    date: (v: Instant) => dt(v)?.setLocale(locale).toFormat('ccc d LLL yyyy') ?? '—',
    /** "6 Feb" or "6 Feb 2027" when not this year */
    shortDate: (v: Instant) => {
      const d = dt(v);
      if (!d) return '—';
      return d.setLocale(locale).toFormat(d.year === today().year ? 'd LLL' : 'd LLL yyyy');
    },
    time: (v: Instant) => dt(v)?.setLocale(locale).toFormat('h:mm a').toLowerCase() ?? '—',
    dateTime: (v: Instant) =>
      dt(v)
        ?.setLocale(locale)
        .toFormat('ccc d LLL yyyy, h:mm a')
        .replace(/AM|PM/, (m) => m.toLowerCase()) ?? '—',
    /** "Today", "Tomorrow", "Yesterday", "in 3 days", "4 days ago" (calendar days in the org zone) */
    relativeDay: (v: Instant) => {
      const d = dt(v);
      if (!d) return '—';
      const diff = Math.round(d.startOf('day').diff(today(), 'days').days);
      if (diff === 0) return 'Today';
      if (diff === 1) return 'Tomorrow';
      if (diff === -1) return 'Yesterday';
      if (diff > 1 && diff < 14) return `in ${diff} days`;
      if (diff < -1 && diff > -14) return `${-diff} days ago`;
      return d.setLocale(locale).toFormat(d.year === today().year ? 'd LLL' : 'd LLL yyyy');
    },
    daysFromToday: (v: Instant) => {
      const d = dt(v);
      return d ? Math.round(d.startOf('day').diff(today(), 'days').days) : null;
    },
    /** Calendar date without a zone ("2027-02-06" → "Sat 6 Feb 2027"). */
    calendarDate: (iso: string | null | undefined) => {
      if (!iso) return '—';
      const d = DateTime.fromISO(iso, { zone: 'utc' });
      return d.isValid ? d.setLocale(locale).toFormat('ccc d LLL yyyy') : iso;
    },
    timeRange: (start: Instant, end: Instant, ownZone?: string) => {
      const z = ownZone ?? zone;
      const s = toDateTime(start, z);
      const e = toDateTime(end, z);
      if (!s || !e) return '—';
      const fmt = (x: DateTime) =>
        x
          .setLocale(locale)
          .toFormat(x.minute === 0 ? 'h a' : 'h:mm a')
          .toLowerCase();
      return `${fmt(s)} – ${fmt(e)}`;
    },
    zoneLabel: (z = zone) => DateTime.now().setZone(z).toFormat('ZZZZ'),
  };
}

export type Formatter = ReturnType<typeof createFormatter>;

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (
    ((parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '')).toUpperCase() ||
    '·'
  );
}

export function pluralise(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Local wall-clock value for <input type="datetime-local"> in a zone. */
export function toLocalInput(value: Instant, zone: string): string {
  const d = toDateTime(value, zone);
  return d ? d.toFormat("yyyy-LL-dd'T'HH:mm") : '';
}

/** <input type="datetime-local"> value interpreted in a zone, to a UTC ISO string. */
export function fromLocalInput(value: string, zone: string): string | null {
  if (!value) return null;
  const d = DateTime.fromISO(value, { zone });
  return d.isValid ? d.toUTC().toISO() : null;
}
