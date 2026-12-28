'use client';

import type { BookingSummary, CalendarResponse } from '@clientflow/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { CalendarDays, ChevronLeft, ChevronRight, Download } from 'lucide-react';
import { DateTime } from 'luxon';
import Link from 'next/link';
import { Suspense, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { BookingDrawer } from '@/components/calendar/booking-drawer';
import { Button, LinkButton } from '@/components/ui/button';
import { Select } from '@/components/ui/field';
import { PageHeader, Segmented, useTitle } from '@/components/ui/page';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/states';
import { BookingPill } from '@/components/ui/status';
import { api, qs } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useUrlState } from '@/lib/url-state';

const HOUR = 48;

function useNarrow() {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia('(max-width: 860px)');
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => window.matchMedia('(max-width: 860px)').matches,
    () => false,
  );
}

type View = 'week' | 'month' | 'list';

function rangeFor(view: View, anchor: DateTime) {
  if (view === 'week') {
    const start = anchor.startOf('week');
    return { start, end: start.plus({ days: 7 }) };
  }
  if (view === 'month') {
    const start = anchor.startOf('month').startOf('week');
    const end = anchor.endOf('month').endOf('week').plus({ milliseconds: 1 });
    return { start, end };
  }
  const start = anchor.startOf('day');
  return { start, end: start.plus({ days: 42 }) };
}

function WeekView({
  data,
  days,
  onOpen,
  resourceIndex,
  now,
}: {
  data: CalendarResponse;
  days: DateTime[];
  onOpen: (id: string) => void;
  resourceIndex: Map<string, number>;
  now: DateTime;
}) {
  const { f } = useSession();
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 7 * HOUR - 12;
  }, []);
  const zone = data.timezone;
  return (
    <div className="week" ref={scroller} role="grid" aria-label="Week">
      <div className="week-corner" />
      {days.map((d) => {
        const iso = d.toISODate()!;
        const pencils = data.unbookedEvents.filter((u) => u.eventDate === iso);
        return (
          <div key={iso} className={`week-head${d.hasSame(now, 'day') ? ' today' : ''}`} role="columnheader">
            <div className="dow">{d.toFormat('ccc')}</div>
            <div className="dom">{d.toFormat('d LLL')}</div>
            {pencils.length ? (
              <div className="allday">
                {pencils.map((p) => (
                  <Link
                    key={p.enquiryId}
                    href={`/enquiries/${p.enquiryId}`}
                    className="chip pencil"
                    title={`Not booked yet: ${p.title}`}
                  >
                    {p.title}
                  </Link>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
      <div className="week-hours" aria-hidden>
        {Array.from({ length: 24 }, (_, h) => (
          <div key={h} className="week-hour-label">
            {h === 0 ? '' : DateTime.fromObject({ hour: h }).toFormat('h a').toLowerCase()}
          </div>
        ))}
      </div>
      {days.map((d) => {
        const dayStart = d.startOf('day');
        const dayEnd = dayStart.plus({ days: 1 });
        const events = data.bookings.filter((b) => {
          const s = DateTime.fromISO(String(b.startsAt), { zone });
          const e = DateTime.fromISO(String(b.endsAt), { zone });
          return s < dayEnd && e > dayStart;
        });
        const blocks = data.blocks.filter(
          (bl) =>
            DateTime.fromISO(String(bl.startsAt), { zone }) < dayEnd &&
            DateTime.fromISO(String(bl.endsAt), { zone }) > dayStart,
        );
        return (
          <div
            key={d.toISODate()}
            className={`week-col${d.hasSame(now, 'day') ? ' today' : ''}`}
            style={{ height: 24 * HOUR }}
            role="gridcell"
            aria-label={d.toFormat('cccc d LLLL')}
          >
            {blocks.map((bl) => {
              const s = DateTime.max(DateTime.fromISO(String(bl.startsAt), { zone }), dayStart);
              const e = DateTime.min(DateTime.fromISO(String(bl.endsAt), { zone }), dayEnd);
              const top = (s.diff(dayStart, 'minutes').minutes / 60) * HOUR;
              const height = Math.max(18, (e.diff(s, 'minutes').minutes / 60) * HOUR);
              const who = data.resources.find((r) => r.id === bl.resourceId)?.name;
              return (
                <div key={bl.id} className="block" style={{ top, height }}>
                  {who}: {bl.reason}
                </div>
              );
            })}
            {events.map((b) => {
              const s = DateTime.max(DateTime.fromISO(String(b.startsAt), { zone }), dayStart);
              const e = DateTime.min(DateTime.fromISO(String(b.endsAt), { zone }), dayEnd);
              const top = (s.diff(dayStart, 'minutes').minutes / 60) * HOUR;
              const height = Math.max(22, (e.diff(s, 'minutes').minutes / 60) * HOUR - 2);
              return (
                <button
                  key={b.id}
                  type="button"
                  className={`event ${b.status}`}
                  data-resource={resourceIndex.get(b.resource.id) ?? 0}
                  style={{ top, height }}
                  onClick={() => onOpen(b.id)}
                  aria-label={`${b.title}, ${f.timeRange(b.startsAt, b.endsAt)}, ${b.resource.name}, ${b.status}`}
                >
                  <div className="t">{f.timeRange(b.startsAt, b.endsAt)}</div>
                  <div className="n">{b.title}</div>
                  {height > 60 ? <div className="t">{b.resource.name}</div> : null}
                </button>
              );
            })}
            {d.hasSame(now, 'day') ? (
              <div
                className="now-line"
                style={{ top: (now.diff(dayStart, 'minutes').minutes / 60) * HOUR }}
                aria-hidden
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function MonthView({
  data,
  anchor,
  onOpen,
  now,
}: {
  data: CalendarResponse;
  anchor: DateTime;
  onOpen: (id: string) => void;
  now: DateTime;
}) {
  const { f } = useSession();
  const zone = data.timezone;
  const start = anchor.startOf('month').startOf('week');
  const cells = Array.from(
    { length: Math.ceil(anchor.endOf('month').endOf('week').diff(start, 'days').days) },
    (_, i) => start.plus({ days: i }),
  );
  return (
    <div className="month" role="grid" aria-label={anchor.toFormat('LLLL yyyy')}>
      {cells.slice(0, 7).map((d) => (
        <div key={d.toFormat('c')} className="month-dow" role="columnheader">
          {d.toFormat('ccc')}
        </div>
      ))}
      {cells.map((d) => {
        const iso = d.toISODate()!;
        const dayEnd = d.plus({ days: 1 });
        const items = data.bookings.filter(
          (b) =>
            DateTime.fromISO(String(b.startsAt), { zone }) < dayEnd &&
            DateTime.fromISO(String(b.endsAt), { zone }) > d,
        );
        const pencils = data.unbookedEvents.filter((u) => u.eventDate === iso);
        const blocked = data.blocks.filter(
          (bl) =>
            DateTime.fromISO(String(bl.startsAt), { zone }) < dayEnd &&
            DateTime.fromISO(String(bl.endsAt), { zone }) > d,
        );
        return (
          <div
            key={iso}
            className={`month-cell${d.month !== anchor.month ? ' other' : ''}${d.hasSame(now, 'day') ? ' today' : ''}`}
            role="gridcell"
            aria-label={d.toFormat('cccc d LLLL')}
          >
            <span className="dom">{d.day}</span>
            {items.slice(0, 3).map((b) => (
              <button
                key={b.id}
                type="button"
                className="chip"
                onClick={() => onOpen(b.id)}
                title={`${f.time(b.startsAt)} ${b.title} · ${b.resource.name}`}
                style={
                  b.status === 'cancelled' ? { textDecoration: 'line-through', opacity: 0.7 } : undefined
                }
              >
                <span className="tnum muted">{f.time(b.startsAt)}</span> {b.title}
              </button>
            ))}
            {items.length > 3 ? <span className="xsmall muted">+{items.length - 3} more</span> : null}
            {pencils.map((p) => (
              <Link
                key={p.enquiryId}
                href={`/enquiries/${p.enquiryId}`}
                className="chip pencil"
                title={`Not booked yet: ${p.title}`}
              >
                {p.title}
              </Link>
            ))}
            {blocked.slice(0, 1).map((bl) => (
              <span key={bl.id} className="chip blocked">
                {data.resources.find((r) => r.id === bl.resourceId)?.name}: {bl.reason}
              </span>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function ListView({ data, onOpen }: { data: CalendarResponse; onOpen: (id: string) => void }) {
  const { f } = useSession();
  const zone = data.timezone;
  const groups = useMemo(() => {
    const map = new Map<string, BookingSummary[]>();
    for (const b of [...data.bookings].sort((a, b) => String(a.startsAt).localeCompare(String(b.startsAt)))) {
      const key = DateTime.fromISO(String(b.startsAt), { zone }).toISODate()!;
      map.set(key, [...(map.get(key) ?? []), b]);
    }
    return [...map.entries()];
  }, [data, zone]);
  if (!groups.length) {
    return (
      <div className="panel">
        <EmptyState icon={<CalendarDays />} title="Nothing booked in the next six weeks">
          Bookings appear here when you convert an accepted quote.
        </EmptyState>
      </div>
    );
  }
  return (
    <div className="panel">
      {groups.map(([day, items]) => (
        <div className="agenda-day" key={day}>
          <div className="agenda-day-head">
            {f.relativeDay(items[0]!.startsAt)}{' '}
            <span className="muted small">{f.date(items[0]!.startsAt)}</span>
          </div>
          {items.map((b) => (
            <button
              key={b.id}
              type="button"
              className="agenda-item"
              onClick={() => onOpen(b.id)}
              style={{ width: '100%', border: 0, background: 'none', textAlign: 'left', cursor: 'pointer' }}
            >
              <span className="time">{f.timeRange(b.startsAt, b.endsAt, b.timezone)}</span>
              <span className="grow">
                <span style={{ fontWeight: 500 }}>{b.title}</span>
                <span className="muted small" style={{ display: 'block' }}>
                  {b.resource.name}
                  {b.venue && b.venue !== b.resource.name ? ` · ${b.venue}` : ''}
                </span>
              </span>
              <BookingPill status={b.status} />
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

function CalendarView() {
  useTitle('Calendar');
  const { org, now: nowMs } = useSession();
  const { get, set } = useUrlState();
  const narrow = useNarrow();
  const zone = org.timezone;
  const now = DateTime.fromJSDate(nowMs()).setZone(zone);
  const requested = (get('view') as View) || 'week';
  const view: View = narrow
    ? 'list'
    : requested === 'month'
      ? 'month'
      : requested === 'list'
        ? 'list'
        : 'week';
  const anchor = get('date') ? DateTime.fromISO(get('date'), { zone }) : now;
  const { start, end } = rangeFor(view, anchor.isValid ? anchor : now);
  const resource = get('resource');
  const bookingId = get('booking') || null;
  const params = {
    from: start.toUTC().toISO()!,
    to: end.toUTC().toISO()!,
    resourceId: resource || undefined,
  };
  const query = useQuery({
    queryKey: ['calendar', params],
    queryFn: () => api<CalendarResponse>(`/calendar${qs(params)}`),
    placeholderData: keepPreviousData,
  });
  const resourceIndex = useMemo(
    () => new Map((query.data?.resources ?? []).map((r, i) => [r.id, i % 4])),
    [query.data?.resources],
  );
  const days = Array.from({ length: 7 }, (_, i) => start.plus({ days: i }));
  const step = view === 'month' ? { months: 1 } : view === 'week' ? { weeks: 1 } : { weeks: 6 };
  const go = (d: DateTime) => set({ date: d.toISODate() });
  const last = start.plus({ days: 6 });
  const title =
    view === 'month'
      ? anchor.toFormat('LLLL yyyy')
      : view === 'week'
        ? start.month === last.month
          ? `${start.toFormat('d')} – ${last.toFormat('d LLL yyyy')}`
          : `${start.toFormat(start.year === last.year ? 'd LLL' : 'd LLL yyyy')} – ${last.toFormat('d LLL yyyy')}`
        : `Six weeks from ${start.toFormat('d LLL yyyy')}`;

  return (
    <div className="content" style={{ maxWidth: 1560 }}>
      <PageHeader
        title="Calendar"
        meta={`Times in ${zone.replace(/_/g, ' ')}`}
        actions={
          <LinkButton href="/api/calendar.ics" external icon={<Download />}>
            Export .ics
          </LinkButton>
        }
      />
      <div className="cal-toolbar">
        <Button size="small" icon={<ChevronLeft />} label="Previous" onClick={() => go(anchor.minus(step))} />
        <Button size="small" onClick={() => set({ date: null })}>
          Today
        </Button>
        <Button size="small" icon={<ChevronRight />} label="Next" onClick={() => go(anchor.plus(step))} />
        <h2 className="cal-title" aria-live="polite">
          {title}
        </h2>
        <span className="grow" />
        <Select
          value={resource}
          onChange={(e) => set({ resource: e.target.value || null })}
          aria-label="Resource"
          style={{ width: 200 }}
        >
          <option value="">All people and rooms</option>
          {(query.data?.resources ?? []).map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </Select>
        {!narrow ? (
          <Segmented
            label="View"
            value={view}
            onChange={(v) => set({ view: v === 'week' ? null : v })}
            options={[
              { value: 'week', label: 'Week' },
              { value: 'month', label: 'Month' },
              { value: 'list', label: 'List' },
            ]}
          />
        ) : null}
      </div>
      {query.isPending ? (
        <Skeleton height={520} />
      ) : query.error ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : view === 'week' ? (
        <WeekView
          data={query.data}
          days={days}
          onOpen={(id) => set({ booking: id })}
          resourceIndex={resourceIndex}
          now={now}
        />
      ) : view === 'month' ? (
        <MonthView
          data={query.data}
          anchor={anchor.isValid ? anchor : now}
          onOpen={(id) => set({ booking: id })}
          now={now}
        />
      ) : (
        <ListView data={query.data} onOpen={(id) => set({ booking: id })} />
      )}
      {view !== 'list' && query.data ? (
        <div className="legend" aria-label="Legend">
          {query.data.resources.map((r, i) => (
            <span key={r.id}>
              <i
                style={{
                  borderLeftColor: ['var(--accent)', 'var(--slate)', 'var(--olive)', 'var(--ochre)'][i % 4],
                }}
              />
              {r.name}
            </span>
          ))}
          <span>
            <i style={{ borderLeft: '2px dashed var(--ochre)', background: 'transparent' }} />
            Enquiry date, not booked
          </span>
          <span>
            <i
              style={{
                borderLeft: 0,
                background:
                  'repeating-linear-gradient(135deg, transparent 0 3px, rgba(107,100,91,.25) 3px 4px)',
              }}
            />
            Unavailable
          </span>
        </div>
      ) : null}
      <BookingDrawer bookingId={bookingId} onClose={() => set({ booking: null })} />
    </div>
  );
}

export default function CalendarPage() {
  return (
    <Suspense
      fallback={
        <div className="content">
          <Skeleton height={520} />
        </div>
      }
    >
      <CalendarView />
    </Suspense>
  );
}
