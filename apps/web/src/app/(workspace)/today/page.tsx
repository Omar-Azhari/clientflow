'use client';

import { ENQUIRY_STAGE_LABELS, type BookingSummary, type TodayResponse } from '@clientflow/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CalendarDays, Check, Plus, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { FollowUpActions } from '@/components/enquiries/follow-up';
import { NewEnquiryDrawer } from '@/components/enquiries/new-enquiry';
import { Button, LinkButton } from '@/components/ui/button';
import { PageHeader, Panel, useTitle } from '@/components/ui/page';
import { EmptyState, ErrorState, SkeletonPanel } from '@/components/ui/states';
import { BookingPill, InvoicePill, QuotePill } from '@/components/ui/status';
import { api } from '@/lib/api';
import { toDateTime } from '@/lib/format';
import { K } from '@/lib/mutations';
import { useSession } from '@/lib/session';

function groupByDay(bookings: BookingSummary[], zone: string) {
  const groups = new Map<string, BookingSummary[]>();
  for (const b of bookings) {
    const key = toDateTime(b.startsAt, zone)?.toISODate() ?? 'unknown';
    groups.set(key, [...(groups.get(key) ?? []), b]);
  }
  return [...groups.entries()];
}

export default function TodayPage() {
  useTitle('Today');
  const { f, org, me, canWrite, now } = useSession();
  const [newOpen, setNewOpen] = useState(false);
  const today = useQuery({ queryKey: K.today, queryFn: () => api<TodayResponse>('/today') });
  const d = today.data;
  const firstName = me.user.name.split(' ')[0];
  const pending = d?.onboarding.filter((s) => !s.done) ?? [];

  return (
    <div className="content">
      <PageHeader
        title="Today"
        meta={`${f.date(now())} · ${org.timezone.replace(/_/g, ' ')}`}
        actions={
          canWrite ? (
            <Button variant="primary" icon={<Plus />} onClick={() => setNewOpen(true)}>
              New enquiry
            </Button>
          ) : null
        }
      />
      {today.isPending ? (
        <div className="columns">
          <div className="stack-l">
            <SkeletonPanel lines={5} />
            <SkeletonPanel lines={4} />
          </div>
          <SkeletonPanel lines={6} />
        </div>
      ) : today.error ? (
        <ErrorState error={today.error} onRetry={() => void today.refetch()} />
      ) : d ? (
        <div className="stack-l">
          {pending.length ? (
            <Panel
              title={`Finish setting up, ${firstName}`}
              sub={`${d.onboarding.length - pending.length} of ${d.onboarding.length} done`}
              flush
            >
              <ul className="checklist">
                {d.onboarding.map((s) => (
                  <li key={s.key} className={s.done ? 'done' : ''}>
                    <span className="box" aria-hidden>
                      {s.done ? <Check /> : null}
                    </span>
                    <span className="label grow">{s.label}</span>
                    {s.done ? (
                      <span className="visually-hidden">Done</span>
                    ) : (
                      <Link href={s.href} className="link-button small">
                        Start
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}

          <nav className="pipeline-strip" aria-label="Pipeline">
            {d.pipeline.map((p) => (
              <Link key={p.stage} href={`/enquiries?stage=${p.stage}`}>
                <div className="label">{ENQUIRY_STAGE_LABELS[p.stage]}</div>
                <div className="count">{p.count}</div>
                <div className="value">{f.money(p.valueMinor)}</div>
              </Link>
            ))}
          </nav>

          <div className="columns">
            <div className="stack-l">
              <Panel
                title="Follow-ups"
                sub={
                  d.followUps.length ? `${d.followUps.filter((x) => x.overdue).length} overdue` : undefined
                }
                actions={
                  <LinkButton href="/enquiries?followUpDue=true" size="small" variant="ghost">
                    All
                  </LinkButton>
                }
                flush
              >
                {d.followUps.length ? (
                  <ul className="list-rows">
                    {d.followUps.map((e) => (
                      <li key={e.id} className="spread" style={{ alignItems: 'flex-start' }}>
                        <div className="grow">
                          <Link
                            href={`/enquiries/${e.id}`}
                            style={{ fontWeight: 500, textDecoration: 'none' }}
                          >
                            {e.title}
                          </Link>
                          <div className="small ink-2">{e.nextStep ?? 'Follow up'}</div>
                          <div
                            className="xsmall row"
                            style={{
                              gap: 6,
                              marginTop: 2,
                              color: e.overdue ? 'var(--brick)' : 'var(--ink-3)',
                            }}
                          >
                            {e.overdue ? <TriangleAlert size={12} aria-hidden /> : null}
                            {e.overdue ? 'Overdue · ' : 'Due '}
                            {f.relativeDay(e.nextFollowUpAt)} {f.time(e.nextFollowUpAt)} ·{' '}
                            {ENQUIRY_STAGE_LABELS[e.stage]}
                          </div>
                        </div>
                        <FollowUpActions enquiry={e} />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <EmptyState title="Nothing to chase today">
                    Follow-ups you schedule on an enquiry show up here on the day they are due.
                  </EmptyState>
                )}
              </Panel>

              <Panel
                title="Schedule"
                sub={d.range.label}
                actions={
                  <LinkButton href="/calendar" size="small" variant="ghost" icon={<CalendarDays />}>
                    Calendar
                  </LinkButton>
                }
                flush
              >
                {d.schedule.length ? (
                  groupByDay(d.schedule, org.timezone).map(([day, items]) => (
                    <div className="agenda-day" key={day}>
                      <div className="agenda-day-head">
                        {f.relativeDay(items[0]!.startsAt)}{' '}
                        <span className="muted small">{f.date(items[0]!.startsAt)}</span>
                      </div>
                      {items.map((b) => (
                        <Link key={b.id} href={`/calendar?booking=${b.id}`} className="agenda-item">
                          <span className="time">{f.timeRange(b.startsAt, b.endsAt, b.timezone)}</span>
                          <span className="grow">
                            <span style={{ fontWeight: 500 }}>{b.title}</span>
                            <span className="muted small" style={{ display: 'block' }}>
                              {b.resource.name}
                              {b.venue && b.venue !== b.resource.name ? ` · ${b.venue}` : ''}
                            </span>
                          </span>
                          <BookingPill status={b.status} />
                        </Link>
                      ))}
                    </div>
                  ))
                ) : (
                  <EmptyState title="No bookings in the next week">
                    Accepted quotes become bookings when you convert them.
                  </EmptyState>
                )}
              </Panel>
            </div>

            <div className="stack-l">
              <Panel
                title="Unpaid invoices"
                actions={
                  <LinkButton href="/invoices?status=unpaid" size="small" variant="ghost">
                    All
                  </LinkButton>
                }
                flush
              >
                {d.unpaidInvoices.length ? (
                  <ul className="list-rows">
                    {d.unpaidInvoices.map((i) => (
                      <li key={i.id}>
                        <Link
                          href={`/invoices/${i.id}`}
                          className="spread"
                          style={{ textDecoration: 'none', alignItems: 'flex-start' }}
                        >
                          <span className="grow">
                            <span style={{ fontWeight: 500 }}>{i.client.name}</span>
                            <span className="small muted" style={{ display: 'block' }}>
                              <span className="mono">{i.reference}</span> · due {f.relativeDay(i.dueAt)}
                            </span>
                          </span>
                          <span style={{ textAlign: 'right' }}>
                            <span className="tnum" style={{ display: 'block', fontWeight: 500 }}>
                              {f.money(i.outstandingMinor, i.currency)}
                            </span>
                            <InvoicePill status={i.displayStatus} />
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <EmptyState title="Nothing outstanding">Every issued invoice is paid.</EmptyState>
                )}
              </Panel>

              <Panel title="Waiting on clients" sub="Quotes sent, not answered" flush>
                {d.quotesAwaiting.length ? (
                  <ul className="list-rows">
                    {d.quotesAwaiting.map((q) => {
                      const days = f.daysFromToday(q.expiresAt);
                      return (
                        <li key={q.id}>
                          <Link
                            href={`/quotes/${q.id}`}
                            className="spread"
                            style={{ textDecoration: 'none', alignItems: 'flex-start' }}
                          >
                            <span className="grow">
                              <span style={{ fontWeight: 500 }}>{q.client.name}</span>
                              <span className="small muted" style={{ display: 'block' }}>
                                <span className="mono">{q.reference}</span> ·{' '}
                                {q.effectiveStatus === 'expired' ? (
                                  'expired'
                                ) : days !== null && days <= 3 ? (
                                  <span style={{ color: 'var(--ochre)' }}>
                                    expires {f.relativeDay(q.expiresAt)}
                                  </span>
                                ) : (
                                  `expires ${f.shortDate(q.expiresAt)}`
                                )}
                              </span>
                            </span>
                            <span style={{ textAlign: 'right' }}>
                              <span className="tnum" style={{ display: 'block', fontWeight: 500 }}>
                                {f.money(q.totalMinor, q.currency)}
                              </span>
                              <QuotePill status={q.effectiveStatus} />
                            </span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <EmptyState title="No open proposals">
                    Sent quotes waiting for an answer appear here.
                  </EmptyState>
                )}
                <div className="panel-foot">
                  <Link
                    href="/quotes"
                    className="row small"
                    style={{ textDecoration: 'none', color: 'var(--ink-2)' }}
                  >
                    All quotes <ArrowRight size={13} aria-hidden />
                  </Link>
                </div>
              </Panel>
            </div>
          </div>
        </div>
      ) : null}
      <NewEnquiryDrawer open={newOpen} onClose={() => setNewOpen(false)} />
    </div>
  );
}
