'use client';

import type { BookingDetail, Resource } from '@clientflow/shared';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, Mail, Phone, XCircle } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Timeline } from '@/components/common/timeline';
import { SlotCheck, useSlotCheck } from '@/components/quotes/convert';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Drawer } from '@/components/ui/dialog';
import { Checkbox, Field, FormError, Input, Select, Textarea } from '@/components/ui/field';
import { ErrorState, SkeletonPanel } from '@/components/ui/states';
import { BookingPill, InvoicePill } from '@/components/ui/status';
import { api } from '@/lib/api';
import { fromLocalInput, toLocalInput } from '@/lib/format';
import { K, useApiMutation } from '@/lib/mutations';
import { useSession } from '@/lib/session';

function Reschedule({
  booking,
  onDone,
  onCancel,
}: {
  booking: BookingDetail;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { org, f } = useSession();
  const resources = useQuery({
    queryKey: K.settings('resources'),
    queryFn: () => api<Resource[]>('/settings/resources'),
  });
  const [resourceId, setResourceId] = useState(booking.resource.id);
  const [start, setStart] = useState(toLocalInput(booking.startsAt, org.timezone));
  const [end, setEnd] = useState(toLocalInput(booking.endsAt, org.timezone));
  const [reason, setReason] = useState('');
  const [allow, setAllow] = useState(false);
  const startsAt = fromLocalInput(start, org.timezone);
  const endsAt = fromLocalInput(end, org.timezone);
  const check = useSlotCheck(resourceId, startsAt, endsAt, booking.id);
  const invalid = Boolean(startsAt && endsAt && startsAt >= endsAt);
  const blocked = Boolean(check.data?.conflicts.length) || (Boolean(check.data?.warnings.length) && !allow);
  const keys = [
    K.booking(booking.id),
    K.calendar,
    K.today,
    ...(booking.enquiryId ? [K.enquiry(booking.enquiryId)] : []),
  ];
  const save = useApiMutation(
    () =>
      api(`/bookings/${booking.id}/reschedule`, {
        method: 'POST',
        body: {
          startsAt,
          endsAt,
          resourceId,
          reason: reason.trim(),
          allowOutsideAvailability: allow || undefined,
        },
      }),
    { invalidate: keys, success: 'Booking moved', errorTitle: false, onSuccess: onDone },
  );
  const unchanged =
    startsAt === new Date(booking.startsAt).toISOString() &&
    endsAt === new Date(booking.endsAt).toISOString() &&
    resourceId === booking.resource.id;
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (!blocked && !invalid && reason.trim() && !unchanged) save.mutate();
      }}
    >
      <div className="form-grid">
        <Field label="Who" className="span-2">
          <Select value={resourceId} onChange={(e) => setResourceId(e.target.value)}>
            {(
              resources.data ?? [
                { id: booking.resource.id, name: booking.resource.name, active: true } as Resource,
              ]
            )
              .filter((r) => r.active || r.id === booking.resource.id)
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
        <Field label="Ends" error={invalid ? 'End must be after the start.' : null}>
          <Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
        </Field>
        <Field label="Reason" className="span-2" hint="Recorded in the booking history and audit log.">
          <Input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            placeholder="Client asked to move to the afternoon"
          />
        </Field>
      </div>
      {!unchanged ? <SlotCheck check={check} f={f} allowOutside={allow} setAllowOutside={setAllow} /> : null}
      <p className="xsmall muted">
        Reminders are rescheduled to match. The client is not emailed automatically; let them know the new
        time.
      </p>
      <FormError error={save.error} />
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <Button onClick={onCancel}>Back</Button>
        <Button
          type="submit"
          variant="primary"
          busy={save.isPending}
          disabled={blocked || invalid || !reason.trim() || unchanged || check.isFetching}
        >
          Move booking
        </Button>
      </div>
    </form>
  );
}

export function BookingDrawer({ bookingId, onClose }: { bookingId: string | null; onClose: () => void }) {
  const { f, canWrite } = useSession();
  const [mode, setMode] = useState<'view' | 'reschedule'>('view');
  const [cancelOpen, setCancelOpen] = useState(false);
  const [lost, setLost] = useState(false);
  const [notes, setNotes] = useState<string | null>(null);
  const query = useQuery({
    queryKey: K.booking(bookingId ?? ''),
    queryFn: () => api<BookingDetail>(`/bookings/${bookingId}`),
    enabled: Boolean(bookingId),
  });
  const b = query.data;
  useEffect(() => {
    setMode('view');
    setNotes(null);
  }, [bookingId]);
  const keys = [
    K.booking(bookingId ?? ''),
    K.calendar,
    K.today,
    ...(b?.enquiryId ? [K.enquiry(b.enquiryId), K.enquiries] : []),
  ];
  const cancel = useApiMutation(
    (reason: string) =>
      api(`/bookings/${bookingId}/cancel`, { method: 'POST', body: { reason, markEnquiryLost: lost } }),
    {
      invalidate: keys,
      success: 'Booking cancelled',
      errorTitle: false,
      onSuccess: () => setCancelOpen(false),
    },
  );
  const saveNotes = useApiMutation(
    () => api(`/bookings/${bookingId}`, { method: 'PATCH', body: { internalNotes: notes?.trim() || null } }),
    {
      invalidate: [K.booking(bookingId ?? '')],
      success: 'Notes saved',
      errorTitle: 'Notes not saved',
      onSuccess: () => setNotes(null),
    },
  );
  const active = b && b.status !== 'cancelled' && b.status !== 'completed';
  const zoneNote = b && b.timezone !== f.zone ? ` (${b.timezone.replace(/_/g, ' ')})` : '';

  return (
    <Drawer
      open={Boolean(bookingId)}
      onClose={onClose}
      title={b?.title ?? 'Booking'}
      subtitle={
        b ? `${f.date(b.startsAt)} · ${f.timeRange(b.startsAt, b.endsAt, b.timezone)}${zoneNote}` : undefined
      }
      footer={
        b && active && canWrite && mode === 'view' ? (
          <>
            <Button variant="danger" icon={<XCircle />} onClick={() => setCancelOpen(true)}>
              Cancel booking
            </Button>
            <Button variant="primary" icon={<CalendarClock />} onClick={() => setMode('reschedule')}>
              Reschedule
            </Button>
          </>
        ) : undefined
      }
    >
      {query.isPending ? (
        <SkeletonPanel lines={5} />
      ) : query.error || !b ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : mode === 'reschedule' ? (
        <Reschedule booking={b} onDone={() => setMode('view')} onCancel={() => setMode('view')} />
      ) : (
        <div className="stack-l">
          <div className="spread">
            <BookingPill status={b.status} />
            {b.enquiryId ? (
              <Link href={`/enquiries/${b.enquiryId}`} className="small">
                Open enquiry
              </Link>
            ) : null}
          </div>
          {b.status === 'cancelled' ? (
            <div className="notice">
              Cancelled {f.date(b.cancelledAt)}: {b.cancelReason}
            </div>
          ) : null}
          <dl className="dl small">
            <dt>Who</dt>
            <dd>{b.resource.name}</dd>
            <dt>When</dt>
            <dd>
              {f.date(b.startsAt)}, {f.timeRange(b.startsAt, b.endsAt, b.timezone)}
              {zoneNote}
            </dd>
            <dt>Venue</dt>
            <dd>{b.venue ?? '—'}</dd>
            <dt>Client</dt>
            <dd>
              <Link href={`/clients/${b.client.id}`}>{b.client.name}</Link>
              {b.clientEmail ? (
                <a href={`mailto:${b.clientEmail}`} className="row" style={{ marginTop: 4 }}>
                  <Mail size={13} aria-hidden /> {b.clientEmail}
                </a>
              ) : null}
              {b.clientPhone ? (
                <a href={`tel:${b.clientPhone.replace(/\s/g, '')}`} className="row" style={{ marginTop: 2 }}>
                  <Phone size={13} aria-hidden /> {b.clientPhone}
                </a>
              ) : null}
            </dd>
          </dl>
          {b.invoices.length ? (
            <section>
              <h3 className="section-title">Invoices</h3>
              <ul className="list-rows plain small">
                {b.invoices.map((i) => (
                  <li key={i.id} className="spread">
                    <Link href={`/invoices/${i.id}`} className="mono">
                      {i.reference}
                    </Link>
                    <span className="row">
                      <span className="tnum">{f.money(i.totalMinor, i.currency)}</span>
                      <InvoicePill status={i.displayStatus} />
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <section>
            <h3 className="section-title">Internal notes</h3>
            {canWrite ? (
              <div className="stack-s">
                <Textarea
                  rows={3}
                  value={notes ?? b.internalNotes ?? ''}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Shot list, parking, contact on the day…"
                  aria-label="Internal notes"
                />
                {notes !== null && notes !== (b.internalNotes ?? '') ? (
                  <div className="row" style={{ justifyContent: 'flex-end' }}>
                    <Button size="small" onClick={() => setNotes(null)}>
                      Discard
                    </Button>
                    <Button
                      size="small"
                      variant="primary"
                      busy={saveNotes.isPending}
                      onClick={() => saveNotes.mutate()}
                    >
                      Save notes
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="small ink-2" style={{ whiteSpace: 'pre-wrap' }}>
                {b.internalNotes ?? 'No notes.'}
              </p>
            )}
          </section>
          <section>
            <h3 className="section-title">History</h3>
            <Timeline entries={b.history} />
          </section>
        </div>
      )}
      {b ? (
        <ConfirmDialog
          open={cancelOpen}
          onClose={() => setCancelOpen(false)}
          title="Cancel this booking?"
          body={
            <div className="stack-s">
              <p>
                The date is released for {b.resource.name} and booking reminders stop. Invoices are not voided
                automatically: void or keep them from each invoice, depending on your cancellation policy.
              </p>
              {b.enquiryId ? (
                <Checkbox
                  label="The client is not rebooking: mark the enquiry as lost"
                  checked={lost}
                  onChange={(e) => setLost(e.target.checked)}
                />
              ) : null}
            </div>
          }
          confirmLabel="Cancel booking"
          danger
          busy={cancel.isPending}
          error={cancel.error}
          reason={{ label: 'Reason', required: true, placeholder: 'Venue closed, client postponed…' }}
          onConfirm={(r) => cancel.mutate(r)}
        />
      ) : null}
    </Drawer>
  );
}
