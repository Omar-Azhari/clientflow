'use client';

import {
  ENQUIRY_SOURCE_LABELS,
  ENQUIRY_STAGE_LABELS,
  EVENT_TYPE_LABELS,
  MANUAL_ENQUIRY_TRANSITIONS,
  type EnquiryDetail,
  type EnquiryStage,
  type EnquirySource,
  type EventType,
  type QuoteDetail,
  type ServiceItem,
} from '@clientflow/shared';
import { useQuery } from '@tanstack/react-query';
import {
  CalendarDays,
  CircleCheck,
  Ellipsis,
  ExternalLink,
  FileText,
  Link2,
  Mail,
  Pencil,
  Phone,
  Plus,
  ShieldAlert,
} from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { CopyField, Timeline } from '@/components/common/timeline';
import { EditEnquiryDrawer } from '@/components/enquiries/edit-enquiry';
import { FollowUpActions } from '@/components/enquiries/follow-up';
import { Button, LinkButton } from '@/components/ui/button';
import { ConfirmDialog, Modal } from '@/components/ui/dialog';
import { Checkbox, FormError, Textarea } from '@/components/ui/field';
import { Menu, MenuItem, MenuSeparator } from '@/components/ui/menu';
import { PageHeader, Panel, useTitle } from '@/components/ui/page';
import { ErrorState, ReadOnlyNote, SkeletonPanel } from '@/components/ui/states';
import { BookingPill, InvoicePill, QuotePill, StagePill, StatusPill } from '@/components/ui/status';
import { api } from '@/lib/api';
import { K, useApiMutation } from '@/lib/mutations';
import { useSession } from '@/lib/session';

function NewQuoteModal({
  enquiry,
  open,
  onClose,
}: {
  enquiry: EnquiryDetail;
  open: boolean;
  onClose: () => void;
}) {
  const { f } = useSession();
  const router = useRouter();
  const services = useQuery({
    queryKey: K.settings('services'),
    queryFn: () => api<ServiceItem[]>('/settings/services'),
    enabled: open,
  });
  const [picked, setPicked] = useState<string[]>([]);
  const create = useApiMutation(
    () =>
      api<QuoteDetail>(`/enquiries/${enquiry.id}/quotes`, { method: 'POST', body: { serviceIds: picked } }),
    {
      invalidate: [K.enquiry(enquiry.id), K.quotes],
      errorTitle: false,
      onSuccess: (q) => router.push(`/quotes/${q.id}`),
    },
  );
  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title="New quote"
      subtitle={`For ${enquiry.title}. Pick packages or services to start with; you can change everything in the builder.`}
      onSubmit={() => create.mutate()}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={create.isPending}>
            {picked.length
              ? `Start with ${picked.length} item${picked.length === 1 ? '' : 's'}`
              : 'Start with a blank quote'}
          </Button>
        </>
      }
    >
      <div className="stack">
        {services.isPending ? <p className="muted">Loading services…</p> : null}
        <ul className="stack-s">
          {services.data
            ?.filter((s) => s.active)
            .map((s) => (
              <li
                key={s.id}
                className="spread"
                style={{ padding: '8px 0', borderBottom: '1px solid var(--rule-faint)' }}
              >
                <Checkbox
                  checked={picked.includes(s.id)}
                  onChange={(e) =>
                    setPicked((p) => (e.target.checked ? [...p, s.id] : p.filter((x) => x !== s.id)))
                  }
                  label={<span style={{ fontWeight: 500 }}>{s.name}</span>}
                  hint={s.description ?? undefined}
                />
                <span className="tnum nowrap ink-2">
                  {f.money(s.unitPriceMinor)} <span className="muted small">/ {s.unitLabel}</span>
                </span>
              </li>
            ))}
        </ul>
        <FormError error={create.error} />
      </div>
    </Modal>
  );
}

function PortalLinks({ enquiry }: { enquiry: EnquiryDetail }) {
  const { f, canWrite } = useSession();
  const [issued, setIssued] = useState<{ url: string; expiresAt: string } | null>(null);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const issue = useApiMutation(
    () =>
      api<{ url: string; expiresAt: string }>(`/enquiries/${enquiry.id}/portal-links`, { method: 'POST' }),
    {
      invalidate: [K.enquiry(enquiry.id)],
      onSuccess: (r) => setIssued(r),
      errorTitle: 'Could not create a link',
    },
  );
  const revoke = useApiMutation(
    () => api<{ revoked: number }>(`/enquiries/${enquiry.id}/portal-links/revoke`, { method: 'POST' }),
    {
      invalidate: [K.enquiry(enquiry.id)],
      success: (r) => `${r.revoked} link${r.revoked === 1 ? '' : 's'} revoked`,
      errorTitle: false,
      onSuccess: () => {
        setRevokeOpen(false);
        setIssued(null);
      },
    },
  );
  const active = enquiry.portalLinks.filter((l) => l.status === 'active');
  return (
    <Panel
      title="Client portal"
      sub={active.length ? `${active.length} active link${active.length === 1 ? '' : 's'}` : 'No active link'}
      actions={
        canWrite ? (
          <Menu
            trigger={(p) => (
              <Button size="small" variant="ghost" icon={<Ellipsis />} label="Portal link actions" {...p} />
            )}
          >
            {(close) => (
              <>
                <MenuItem icon={<Link2 />} onSelect={() => (close(), issue.mutate())}>
                  Create a link to share
                </MenuItem>
                <MenuItem
                  icon={<ShieldAlert />}
                  danger
                  disabled={!active.length}
                  onSelect={() => (close(), setRevokeOpen(true))}
                >
                  Revoke all links
                </MenuItem>
              </>
            )}
          </Menu>
        ) : null
      }
    >
      <div className="stack-s small">
        {issued ? (
          <div className="stack-s">
            <p className="notice ok">
              New link created. It is shown only now; copy it before leaving this page. Expires{' '}
              {f.date(issued.expiresAt)}.
            </p>
            <CopyField value={issued.url} label="Portal link" />
          </div>
        ) : null}
        {enquiry.portalLinks.length ? (
          <ul className="stack-s">
            {enquiry.portalLinks.slice(0, 4).map((l) => (
              <li key={l.id} className="spread">
                <span>
                  Created {f.shortDate(l.createdAt)}
                  <span className="muted" style={{ display: 'block' }}>
                    {l.status === 'active'
                      ? `Expires ${f.shortDate(l.expiresAt)}`
                      : l.status === 'revoked'
                        ? `Revoked ${f.shortDate(l.revokedAt)}`
                        : 'Expired'}
                    {l.lastUsedAt
                      ? ` · last opened ${f.relativeDay(l.lastUsedAt).toLowerCase()}`
                      : ' · not opened yet'}
                  </span>
                </span>
                <StatusPill status={l.status} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">
            A link is created when you send a quote. Links are secret, expire, and can be revoked.
          </p>
        )}
      </div>
      <ConfirmDialog
        open={revokeOpen}
        onClose={() => setRevokeOpen(false)}
        title="Revoke all portal links?"
        body={
          <>
            Every link for this enquiry stops working immediately, including ones in emails already sent. The
            client will need a new link to view their proposal or pay.
          </>
        }
        confirmLabel="Revoke links"
        danger
        busy={revoke.isPending}
        error={revoke.error}
        onConfirm={() => revoke.mutate()}
      />
    </Panel>
  );
}

export default function EnquiryPage() {
  const { id } = useParams<{ id: string }>();
  const { f, canWrite } = useSession();
  const [editOpen, setEditOpen] = useState(false);
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [completeOpen, setCompleteOpen] = useState(false);
  const [moveTo, setMoveTo] = useState<EnquiryStage | null>(null);
  const [note, setNote] = useState('');
  const query = useQuery({ queryKey: K.enquiry(id), queryFn: () => api<EnquiryDetail>(`/enquiries/${id}`) });
  const e = query.data;
  useTitle(e?.title);
  const keys = [K.enquiry(id), K.enquiries, K.today];
  const addNote = useApiMutation(
    (body: string) => api(`/enquiries/${id}/notes`, { method: 'POST', body: { body } }),
    {
      invalidate: keys,
      success: 'Note added',
      errorTitle: 'Could not add the note',
      onSuccess: () => setNote(''),
    },
  );
  const move = useApiMutation(
    (v: { toStage: EnquiryStage; reason?: string }) =>
      api(`/enquiries/${id}/stage`, { method: 'POST', body: { ...v, expectedStage: e?.stage } }),
    {
      invalidate: keys,
      success: (_r, v) => `Moved to ${ENQUIRY_STAGE_LABELS[v.toStage]}`,
      errorTitle: false,
      onSuccess: () => setMoveTo(null),
    },
  );
  const complete = useApiMutation(
    (n: string) => api(`/enquiries/${id}/complete`, { method: 'POST', body: { note: n || undefined } }),
    {
      invalidate: [...keys, K.calendar, K.reports],
      success: 'Project marked complete',
      errorTitle: false,
      onSuccess: () => setCompleteOpen(false),
    },
  );

  if (query.isPending) {
    return (
      <div className="content">
        <div className="columns">
          <div className="stack-l">
            <SkeletonPanel lines={3} />
            <SkeletonPanel lines={5} />
          </div>
          <SkeletonPanel lines={6} />
        </div>
      </div>
    );
  }
  if (query.error || !e)
    return (
      <div className="content">
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      </div>
    );

  const openQuote = e.quotes.find((q) => q.status === 'draft' || q.status === 'sent');
  const acceptedQuote = e.quotes.find((q) => q.status === 'accepted');
  const closed = e.stage === 'completed' || e.stage === 'lost';
  const activeBooking = e.bookings.find((b) => b.status !== 'cancelled');
  const moves = MANUAL_ENQUIRY_TRANSITIONS[e.stage];

  const primary = !canWrite ? null : e.stage === 'booked' ? (
    <Button
      variant="primary"
      icon={<CircleCheck />}
      onClick={() => setCompleteOpen(true)}
      disabled={!activeBooking}
    >
      Mark project complete
    </Button>
  ) : acceptedQuote && !activeBooking ? (
    <LinkButton href={`/quotes/${acceptedQuote.id}?convert=1`} variant="primary" icon={<CalendarDays />}>
      Convert to booking
    </LinkButton>
  ) : openQuote ? (
    <LinkButton href={`/quotes/${openQuote.id}`} variant="primary" icon={<FileText />}>
      Open {openQuote.status === 'draft' ? 'draft' : 'quote'} {openQuote.reference}
    </LinkButton>
  ) : !closed ? (
    <Button variant="primary" icon={<Plus />} onClick={() => setQuoteOpen(true)}>
      Create quote
    </Button>
  ) : null;

  return (
    <div className="content">
      <PageHeader
        crumbs={[{ href: '/enquiries', label: 'Enquiries' }]}
        title={e.title}
        status={<StagePill stage={e.stage} />}
        meta={
          <span className="row-wrap" style={{ gap: '2px 12px' }}>
            <Link href={`/clients/${e.client.id}`}>{e.client.name}</Link>
            <span>{e.eventDate ? f.calendarDate(e.eventDate) : 'No date yet'}</span>
            {e.venue ? <span>{e.venue}</span> : null}
          </span>
        }
        actions={
          <>
            {canWrite ? (
              <Menu
                trigger={(p) => (
                  <Button icon={<Ellipsis />} {...p}>
                    More
                  </Button>
                )}
              >
                {(close) => (
                  <>
                    <MenuItem icon={<Pencil />} onSelect={() => (close(), setEditOpen(true))}>
                      Edit details
                    </MenuItem>
                    {!closed && !openQuote && e.stage !== 'booked' ? (
                      <MenuItem icon={<Plus />} onSelect={() => (close(), setQuoteOpen(true))}>
                        Create quote
                      </MenuItem>
                    ) : null}
                    {moves.length ? (
                      <>
                        <MenuSeparator />
                        <div className="menu-label">Move to</div>
                        {moves.map((s) => (
                          <MenuItem
                            key={s}
                            danger={s === 'lost'}
                            onSelect={() => (
                              close(),
                              s === 'lost' ? setMoveTo(s) : move.mutate({ toStage: s })
                            )}
                          >
                            {ENQUIRY_STAGE_LABELS[s]}
                          </MenuItem>
                        ))}
                      </>
                    ) : null}
                  </>
                )}
              </Menu>
            ) : (
              <ReadOnlyNote />
            )}
            {primary}
          </>
        }
      />

      <div className="columns">
        <div className="stack-l">
          {!closed ? (
            <Panel title="Next step" actions={<FollowUpActions enquiry={e} />}>
              <div className="spread" style={{ alignItems: 'flex-start' }}>
                <div>
                  <div style={{ fontWeight: 500 }}>{e.nextStep ?? 'No next step written down'}</div>
                  <div className="small muted">
                    {e.nextFollowUpAt ? (
                      <span
                        style={{
                          color: (f.daysFromToday(e.nextFollowUpAt) ?? 0) < 0 ? 'var(--brick)' : undefined,
                        }}
                      >
                        Follow up {f.relativeDay(e.nextFollowUpAt).toLowerCase()} at{' '}
                        {f.time(e.nextFollowUpAt)}
                      </span>
                    ) : (
                      'No follow-up scheduled. Use the menu to set one.'
                    )}
                  </div>
                </div>
              </div>
            </Panel>
          ) : e.stage === 'lost' ? (
            <div className="notice">Marked lost{e.lostReason ? `: ${e.lostReason}` : ''}.</div>
          ) : (
            <div className="notice ok">Project completed {f.date(e.completedAt)}.</div>
          )}

          <Panel
            title="Quotes"
            flush
            actions={
              canWrite && !closed && !openQuote && e.stage !== 'booked' ? (
                <Button size="small" icon={<Plus />} onClick={() => setQuoteOpen(true)}>
                  New quote
                </Button>
              ) : null
            }
          >
            {e.quotes.length ? (
              <table className="table compact">
                <tbody>
                  {e.quotes.map((q) => (
                    <tr key={q.id}>
                      <td>
                        <Link href={`/quotes/${q.id}`} className="primary-cell mono">
                          {q.reference}
                        </Link>
                        <span className="sub">
                          v{q.currentVersion}
                          {q.sentAt ? ` · sent ${f.shortDate(q.sentAt)}` : ' · not sent'}
                          {q.expiresAt && q.status === 'sent' ? ` · expires ${f.shortDate(q.expiresAt)}` : ''}
                        </span>
                      </td>
                      <td>
                        <QuotePill status={q.effectiveStatus} />
                      </td>
                      <td className="num">{f.money(q.totalMinor, q.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="empty-inline">
                No quotes yet.
                {canWrite && !closed
                  ? ' Create one to send the client a proposal they can accept online.'
                  : ''}
              </p>
            )}
          </Panel>

          {e.bookings.length ? (
            <Panel title="Booking" flush>
              <ul className="list-rows">
                {e.bookings.map((b) => (
                  <li key={b.id} className="spread">
                    <span>
                      <Link
                        href={`/calendar?booking=${b.id}&date=${String(b.startsAt).slice(0, 10)}`}
                        style={{ fontWeight: 500 }}
                      >
                        {f.date(b.startsAt)}
                      </Link>
                      <span className="small muted" style={{ display: 'block' }}>
                        {f.timeRange(b.startsAt, b.endsAt, b.timezone)} · {b.resource.name}
                        {b.timezone !== f.zone ? ` · ${b.timezone}` : ''}
                      </span>
                    </span>
                    <BookingPill status={b.status} />
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}

          {e.invoices.length ? (
            <Panel
              title="Invoices"
              sub={e.outstandingMinor > 0 ? `${f.money(e.outstandingMinor)} outstanding` : 'All paid'}
              flush
            >
              <table className="table compact">
                <tbody>
                  {e.invoices.map((i) => (
                    <tr key={i.id}>
                      <td>
                        <Link href={`/invoices/${i.id}`} className="primary-cell mono">
                          {i.reference}
                        </Link>
                        <span className="sub">
                          {i.kind === 'deposit' ? 'Deposit' : i.kind === 'balance' ? 'Balance' : 'Invoice'} ·
                          due {f.shortDate(i.dueAt)}
                        </span>
                      </td>
                      <td>
                        <InvoicePill status={i.displayStatus} />
                      </td>
                      <td className="num">
                        {f.money(i.totalMinor, i.currency)}
                        {i.amountPaidMinor > 0 && i.outstandingMinor > 0 ? (
                          <span className="sub">{f.money(i.outstandingMinor, i.currency)} due</span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>
          ) : null}

          <Panel title="Activity">
            {canWrite ? (
              <form
                className="stack-s"
                style={{ marginBottom: 20 }}
                onSubmit={(ev) => {
                  ev.preventDefault();
                  if (note.trim()) addNote.mutate(note.trim());
                }}
              >
                <label htmlFor="note" className="visually-hidden">
                  Add a note
                </label>
                <Textarea
                  id="note"
                  rows={2}
                  placeholder="Add a note for the team…"
                  value={note}
                  onChange={(ev) => setNote(ev.target.value)}
                  style={{ minHeight: 64 }}
                />
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <Button type="submit" size="small" busy={addNote.isPending} disabled={!note.trim()}>
                    Add note
                  </Button>
                </div>
              </form>
            ) : null}
            <Timeline entries={e.timeline} />
          </Panel>
        </div>

        <div className="stack-l">
          <Panel
            title="Client"
            actions={
              <LinkButton href={`/clients/${e.client.id}`} size="small" variant="ghost">
                Open
              </LinkButton>
            }
          >
            <div className="stack-s">
              <div style={{ fontWeight: 500 }}>{e.clientDetail.name}</div>
              {e.clientDetail.company ? <div className="small muted">{e.clientDetail.company}</div> : null}
              {e.clientDetail.email ? (
                <a href={`mailto:${e.clientDetail.email}`} className="row small">
                  <Mail size={14} aria-hidden /> {e.clientDetail.email}
                </a>
              ) : (
                <span className="small muted">No email on file</span>
              )}
              {e.clientDetail.phone ? (
                <a href={`tel:${e.clientDetail.phone.replace(/\s/g, '')}`} className="row small">
                  <Phone size={14} aria-hidden /> {e.clientDetail.phone}
                </a>
              ) : null}
            </div>
          </Panel>

          <Panel
            title="Details"
            actions={
              canWrite ? (
                <Button
                  size="small"
                  variant="ghost"
                  icon={<Pencil />}
                  label="Edit details"
                  onClick={() => setEditOpen(true)}
                />
              ) : null
            }
          >
            <dl className="dl small">
              <dt>Type</dt>
              <dd>{EVENT_TYPE_LABELS[e.eventType as EventType] ?? e.eventType}</dd>
              <dt>Event date</dt>
              <dd>{e.eventDate ? f.calendarDate(e.eventDate) : '—'}</dd>
              <dt>Venue</dt>
              <dd>{e.venue ?? '—'}</dd>
              <dt>Guests</dt>
              <dd className="tnum">{e.guestCount ?? '—'}</dd>
              <dt>Source</dt>
              <dd>{ENQUIRY_SOURCE_LABELS[e.source as EnquirySource] ?? e.source}</dd>
              <dt>Estimate</dt>
              <dd className="tnum">
                {e.estimatedValueMinor !== null ? f.money(e.estimatedValueMinor) : '—'}
              </dd>
              <dt>Owner</dt>
              <dd>{e.owner?.name ?? 'Unassigned'}</dd>
              <dt>Received</dt>
              <dd>{f.date(e.createdAt)}</dd>
            </dl>
          </Panel>

          {e.message ? (
            <Panel title="Their message">
              <p className="small ink-2" style={{ whiteSpace: 'pre-wrap' }}>
                {e.message}
              </p>
            </Panel>
          ) : null}

          <PortalLinks enquiry={e} />

          <Panel title="Stage history" flush>
            <ul className="list-rows small">
              {e.stageHistory.map((h, i) => (
                <li key={i} className="spread">
                  <span>
                    {h.fromStage ? `${ENQUIRY_STAGE_LABELS[h.fromStage]} → ` : ''}
                    <strong style={{ fontWeight: 500 }}>{ENQUIRY_STAGE_LABELS[h.toStage]}</strong>
                    <span className="muted" style={{ display: 'block' }}>
                      {h.actor}
                      {h.reason ? ` · ${h.reason}` : ''}
                    </span>
                  </span>
                  <span className="muted nowrap">{f.shortDate(h.at)}</span>
                </li>
              ))}
            </ul>
          </Panel>
          {e.quotes.some((q) => q.sentVersion) ? (
            <p className="xsmall muted row">
              <ExternalLink size={12} aria-hidden /> Sent emails are in Automations → Outbox.
            </p>
          ) : null}
        </div>
      </div>

      <EditEnquiryDrawer enquiry={e} open={editOpen} onClose={() => setEditOpen(false)} />
      <NewQuoteModal enquiry={e} open={quoteOpen} onClose={() => setQuoteOpen(false)} />
      <ConfirmDialog
        open={moveTo === 'lost'}
        onClose={() => setMoveTo(null)}
        title="Mark as lost"
        body="Open follow-ups are cleared and the enquiry leaves the active pipeline. You can reopen it later."
        confirmLabel="Mark as lost"
        danger
        busy={move.isPending}
        error={move.error}
        reason={{ label: 'Reason', placeholder: 'Went with another photographer, date unavailable…' }}
        onConfirm={(reason) => move.mutate({ toStage: 'lost', reason })}
      />
      <ConfirmDialog
        open={completeOpen}
        onClose={() => setCompleteOpen(false)}
        title="Mark project complete"
        body={
          <>
            The booking is marked completed and the enquiry closes.
            {e.outstandingMinor > 0 ? (
              <span className="notice warn" style={{ marginTop: 12 }}>
                {f.money(e.outstandingMinor)} is still unpaid. Invoices stay open after completion.
              </span>
            ) : null}
          </>
        }
        confirmLabel="Mark complete"
        busy={complete.isPending}
        error={complete.error}
        reason={{ label: 'Wrap-up note', placeholder: 'Gallery delivered…' }}
        onConfirm={(n) => complete.mutate(n)}
      />
    </div>
  );
}
