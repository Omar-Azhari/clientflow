'use client';

import type {
  AvailabilityWarning,
  BookingConflict,
  QuoteDetail,
  Resource,
  ServiceItem,
} from '@clientflow/shared';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, TriangleAlert } from 'lucide-react';
import { DateTime } from 'luxon';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Drawer } from '@/components/ui/dialog';
import { Checkbox, Field, FormError, Input, Select } from '@/components/ui/field';
import { api, qs } from '@/lib/api';
import { fromLocalInput } from '@/lib/format';
import { K, useApiMutation } from '@/lib/mutations';
import { useSession } from '@/lib/session';

/** Live conflict and availability check for a proposed slot. */
export function useSlotCheck(
  resourceId: string,
  startsAt: string | null,
  endsAt: string | null,
  excludeId?: string,
) {
  const valid = Boolean(resourceId && startsAt && endsAt && startsAt < endsAt);
  return useQuery({
    queryKey: ['slot-check', resourceId, startsAt, endsAt, excludeId],
    queryFn: () =>
      api<{ conflicts: BookingConflict[]; warnings: AvailabilityWarning[] }>(
        `/bookings/conflicts${qs({ resourceId, startsAt, endsAt, excludeId })}`,
      ),
    enabled: valid,
    staleTime: 0,
  });
}

export function SlotCheck({
  check,
  f,
  allowOutside,
  setAllowOutside,
}: {
  check: ReturnType<typeof useSlotCheck>;
  f: ReturnType<typeof useSession>['f'];
  allowOutside: boolean;
  setAllowOutside: (v: boolean) => void;
}) {
  if (check.isFetching && !check.data) return <p className="small muted">Checking the calendar…</p>;
  if (!check.data) return null;
  const { conflicts, warnings } = check.data;
  if (!conflicts.length && !warnings.length)
    return <p className="notice ok">This slot is free and within working hours.</p>;
  return (
    <div className="stack-s" role="status">
      {conflicts.map((c) => (
        <div key={c.id} className="notice danger">
          <TriangleAlert aria-hidden />
          <span>
            Clashes with <strong>{c.title}</strong> ({c.resourceName}, {f.dateTime(c.startsAt)} –{' '}
            {f.time(c.endsAt)}). Double-booking is not allowed; choose another time or person.
          </span>
        </div>
      ))}
      {warnings.map((w, i) => (
        <div key={i} className="notice warn">
          <TriangleAlert aria-hidden />
          <span>{w.message}</span>
        </div>
      ))}
      {!conflicts.length && warnings.length ? (
        <Checkbox
          label="Book it anyway"
          hint="Recorded in the audit log."
          checked={allowOutside}
          onChange={(e) => setAllowOutside(e.target.checked)}
        />
      ) : null}
    </div>
  );
}

export function ConvertDrawer({
  quote,
  open,
  onClose,
}: {
  quote: QuoteDetail;
  open: boolean;
  onClose: () => void;
}) {
  const { org, f } = useSession();
  const router = useRouter();
  const resources = useQuery({
    queryKey: K.settings('resources'),
    queryFn: () => api<Resource[]>('/settings/resources'),
    enabled: open,
  });
  const services = useQuery({
    queryKey: K.settings('services'),
    queryFn: () => api<ServiceItem[]>('/settings/services'),
    enabled: open,
  });
  const minutes = (() => {
    const ids = new Set(quote.version.items.map((i) => i.serviceId));
    const durations = (services.data ?? [])
      .filter((s) => ids.has(s.id) && s.durationMinutes)
      .map((s) => s.durationMinutes!);
    return durations.length ? Math.max(...durations) : 240;
  })();
  const date =
    quote.enquiry.eventDate ?? DateTime.now().setZone(org.timezone).plus({ days: 14 }).toISODate()!;
  const [resourceId, setResourceId] = useState('');
  const [start, setStart] = useState(`${date}T10:00`);
  const [end, setEnd] = useState('');
  const [venue, setVenue] = useState(quote.enquiry.venue ?? '');
  const [allowOutside, setAllowOutside] = useState(false);
  useEffect(() => {
    if (open) {
      setStart(`${date}T10:00`);
      setVenue(quote.enquiry.venue ?? '');
      setAllowOutside(false);
    }
  }, [open, date, quote.enquiry.venue]);
  useEffect(() => {
    if (!resourceId && resources.data?.length)
      setResourceId(
        resources.data.find((r) => r.active && r.kind === 'photographer')?.id ?? resources.data[0]!.id,
      );
  }, [resources.data, resourceId]);
  useEffect(() => {
    const s = DateTime.fromISO(start, { zone: org.timezone });
    if (s.isValid) setEnd(s.plus({ minutes }).toFormat("yyyy-LL-dd'T'HH:mm"));
  }, [start, minutes, org.timezone]);

  const startsAt = fromLocalInput(start, org.timezone);
  const endsAt = fromLocalInput(end, org.timezone);
  const check = useSlotCheck(resourceId, startsAt, endsAt);
  const blocked =
    Boolean(check.data?.conflicts.length) || (Boolean(check.data?.warnings.length) && !allowOutside);
  const invalidRange = Boolean(startsAt && endsAt && startsAt >= endsAt);

  const convert = useApiMutation(
    () =>
      api<{ bookingId: string; invoiceIds: string[] }>(`/quotes/${quote.id}/convert`, {
        method: 'POST',
        body: {
          resourceId,
          startsAt,
          endsAt,
          venue: venue.trim() || null,
          allowOutsideAvailability: allowOutside || undefined,
        },
      }),
    {
      invalidate: [
        K.quote(quote.id),
        K.quotes,
        K.enquiry(quote.enquiryId),
        K.enquiries,
        K.invoices,
        K.calendar,
        K.today,
        K.outbox,
      ],
      success: (r) =>
        `Booked. ${r.invoiceIds.length === 2 ? 'Deposit and balance invoices' : 'Invoice'} issued and the confirmation is in the outbox.`,
      errorTitle: false,
      onSuccess: () => {
        onClose();
        router.push(`/enquiries/${quote.enquiryId}`);
      },
    },
  );
  const deposit = quote.version.depositMinor;
  const total = quote.version.totalMinor;
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Convert to booking"
      subtitle={`${quote.reference} · accepted ${f.date(quote.acceptedAt)}`}
      onSubmit={() => {
        if (!blocked && !invalidRange && startsAt && endsAt) convert.mutate();
      }}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            type="submit"
            variant="primary"
            icon={<CalendarDays />}
            busy={convert.isPending}
            disabled={blocked || invalidRange || !resourceId || check.isFetching}
          >
            Book and issue invoices
          </Button>
        </>
      }
    >
      <div className="stack-l">
        <div className="form-grid">
          <Field label="Who is shooting" className="span-2">
            <Select value={resourceId} onChange={(e) => setResourceId(e.target.value)}>
              {(resources.data ?? [])
                .filter((r) => r.active)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Starts" hint={org.timezone.replace(/_/g, ' ')}>
            <Input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
          </Field>
          <Field label="Ends" error={invalidRange ? 'End must be after the start.' : null}>
            <Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
          </Field>
          <Field label="Venue" optional className="span-2">
            <Input value={venue} onChange={(e) => setVenue(e.target.value)} />
          </Field>
        </div>
        <SlotCheck check={check} f={f} allowOutside={allowOutside} setAllowOutside={setAllowOutside} />
        <section className="panel">
          <header className="panel-head">
            <h3>What happens next</h3>
          </header>
          <div className="panel-body small stack-s">
            <p>The booking is created and the enquiry moves to Booked.</p>
            {deposit > 0 && deposit < total ? (
              <p>
                Two invoices are issued from the accepted total: a deposit of{' '}
                <strong>{f.money(deposit)}</strong>, due {quote.version.depositDueDays} days from today, and
                the balance of <strong>{f.money(total - deposit)}</strong>, due{' '}
                {org.balanceDueDaysBeforeEvent} days before the event.
              </p>
            ) : (
              <p>
                One invoice for <strong>{f.money(total)}</strong> is issued.
              </p>
            )}
            <p>A booking confirmation and the first invoice go to the outbox, and reminders are scheduled.</p>
          </div>
        </section>
        <FormError error={convert.error} />
      </div>
    </Drawer>
  );
}
