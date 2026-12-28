'use client';

import type { JobView, Paginated, WebhookEventView } from '@clientflow/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Clock, FastForward, Play, RotateCcw } from 'lucide-react';
import { Suspense, useState } from 'react';
import { Pagination } from '@/components/common/pagination';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/field';
import { PageHeader, Panel, useTitle } from '@/components/ui/page';
import { ErrorState, SkeletonTable } from '@/components/ui/states';
import { StatusPill } from '@/components/ui/status';
import { api, qs } from '@/lib/api';
import { useApiMutation } from '@/lib/mutations';
import { useRefreshAll, useSession } from '@/lib/session';
import { useUrlState } from '@/lib/url-state';

type ClockInfo = {
  demoMode: boolean;
  now: string;
  offsetMs: number;
  paymentProvider: 'simulator' | 'stripe';
  emailProvider: 'preview' | 'smtp';
};

const JOB_LABELS: Record<string, string> = {
  'email.send': 'Send email',
  'reminder.fire': 'Fire reminder',
  'webhook.process': 'Process payment event',
  'simulator.deliver': 'Deliver simulated payment event',
  'quote.expire': 'Expire quote',
};

function offsetLabel(ms: number) {
  if (!ms) return 'Real time';
  const hours = Math.round(ms / 3_600_000);
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return `${days ? `${days} day${days === 1 ? '' : 's'}` : ''}${days && rest ? ' ' : ''}${rest ? `${rest} hour${rest === 1 ? '' : 's'}` : ''} ahead`;
}

function DemoClock() {
  const { f, isOwner, canWrite } = useSession();
  const refreshAll = useRefreshAll();
  const [custom, setCustom] = useState('');
  const [resetOpen, setResetOpen] = useState(false);
  const clock = useQuery({ queryKey: ['demo-clock'], queryFn: () => api<ClockInfo>('/demo/clock') });
  const advance = useApiMutation(
    (hours: number) =>
      api<{ now: string; jobsRun: number }>('/demo/clock/advance', { method: 'POST', body: { hours } }),
    {
      success: (r) =>
        `Clock moved to ${f.dateTime(r.now)}. ${r.jobsRun} due job${r.jobsRun === 1 ? '' : 's'} ran.`,
      errorTitle: 'Clock not moved',
      onSuccess: () => {
        setCustom('');
        void refreshAll();
      },
    },
  );
  const reset = useApiMutation(() => api('/demo/clock/reset', { method: 'POST' }), {
    success: 'Clock back to real time',
    errorTitle: false,
    onSuccess: () => {
      setResetOpen(false);
      void refreshAll();
    },
  });
  const run = useApiMutation(() => api<{ processed: number }>('/demo/jobs/run', { method: 'POST' }), {
    success: (r) => `${r.processed} due job${r.processed === 1 ? '' : 's'} ran`,
    errorTitle: 'Jobs not run',
    onSuccess: () => void refreshAll(),
  });
  if (clock.isPending) return <SkeletonTable columns={2} rows={3} />;
  if (clock.error) return <ErrorState error={clock.error} onRetry={() => void clock.refetch()} />;
  const c = clock.data;
  const customHours = Number(custom);
  const customOk = Number.isInteger(customHours) && customHours >= 1 && customHours <= 24 * 90;
  return (
    <Panel
      title="Environment"
      sub={c.demoMode ? 'Demo mode is on' : 'Demo controls are off on this installation'}
    >
      <div className="stack-l">
        <dl className="dl small">
          <dt>Payments</dt>
          <dd>
            {c.paymentProvider === 'simulator'
              ? 'Payment simulator. No real money moves; the checkout page is clearly labelled as a simulation.'
              : 'Stripe in test mode, using the keys configured on the server.'}
          </dd>
          <dt>Email</dt>
          <dd>
            {c.emailProvider === 'preview'
              ? 'Preview only. Messages are recorded in the outbox and never delivered.'
              : 'Delivered through the configured SMTP server.'}
          </dd>
          <dt>Studio clock</dt>
          <dd>
            {f.dateTime(c.now)} <span className="muted">({offsetLabel(c.offsetMs)})</span>
          </dd>
        </dl>
        {c.demoMode ? (
          <div className="stack">
            <p className="small ink-2" style={{ maxWidth: 620 }}>
              Move the studio clock forward to see reminders fire, quotes expire and invoices fall overdue
              without waiting. Due background jobs run straight after each move. The clock only ever moves
              forward until you reset it.
            </p>
            {isOwner ? (
              <div className="stack">
                <div className="row-wrap">
                  <span className="small" style={{ fontWeight: 500, minWidth: 96 }}>
                    Move forward
                  </span>
                  {[
                    [1, '1 hour'],
                    [24, '1 day'],
                    [72, '3 days'],
                    [168, '1 week'],
                  ].map(([h, l]) => (
                    <Button
                      key={h}
                      size="small"
                      icon={<FastForward />}
                      busy={advance.isPending && advance.variables === h}
                      disabled={advance.isPending}
                      onClick={() => advance.mutate(h as number)}
                    >
                      {l}
                    </Button>
                  ))}
                </div>
                <form
                  className="row-wrap"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (customOk) advance.mutate(customHours);
                  }}
                >
                  <label className="small" htmlFor="advance-hours" style={{ fontWeight: 500, minWidth: 96 }}>
                    Or by hours
                  </label>
                  <Input
                    id="advance-hours"
                    value={custom}
                    onChange={(e) => setCustom(e.target.value.replace(/[^\d]/g, ''))}
                    inputMode="numeric"
                    placeholder="48"
                    style={{ width: 90 }}
                    aria-invalid={(custom !== '' && !customOk) || undefined}
                  />
                  <Button type="submit" size="small" disabled={!customOk || advance.isPending}>
                    Advance
                  </Button>
                  <span className="grow" />
                  <Button
                    size="small"
                    variant="ghost"
                    icon={<RotateCcw />}
                    disabled={!c.offsetMs}
                    onClick={() => setResetOpen(true)}
                  >
                    Reset to real time
                  </Button>
                </form>
              </div>
            ) : (
              <p className="small muted">Only owners can move the demo clock.</p>
            )}
            {canWrite ? (
              <div>
                <Button icon={<Play />} busy={run.isPending} onClick={() => run.mutate()}>
                  Run due jobs now
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      <ConfirmDialog
        open={resetOpen}
        onClose={() => setResetOpen(false)}
        title="Reset the demo clock?"
        body="The studio clock returns to real time. Anything that already happened at the advanced time (sent reminders, overdue flags already recorded) stays in the history."
        confirmLabel="Reset clock"
        busy={reset.isPending}
        error={reset.error}
        onConfirm={() => reset.mutate()}
      />
    </Panel>
  );
}

function Jobs() {
  const { f, isOwner } = useSession();
  const { get, set } = useUrlState();
  const status = get('jstatus');
  const page = Math.max(1, Number(get('jpage') || 1));
  const params = { status: status || undefined, page, pageSize: 15 };
  const list = useQuery({
    queryKey: ['ops-jobs', params],
    queryFn: () => api<Paginated<JobView>>(`/ops/jobs${qs(params)}`),
    placeholderData: keepPreviousData,
    refetchInterval: 15_000,
  });
  const retry = useApiMutation((id: string) => api(`/ops/jobs/${id}/retry`, { method: 'POST' }), {
    invalidate: [['ops-jobs']],
    success: 'Job queued again',
    errorTitle: 'Retry failed',
  });
  return (
    <Panel
      title="Background jobs"
      sub="Email delivery, reminders and payment events run here, with retries and backoff."
      flush
      actions={
        <Select
          value={status}
          onChange={(e) => set({ jstatus: e.target.value || null, jpage: null })}
          aria-label="Job status"
          style={{ width: 150 }}
        >
          <option value="">Every status</option>
          <option value="pending">Pending</option>
          <option value="running">Running</option>
          <option value="done">Done</option>
          <option value="dead">Failed</option>
        </Select>
      }
    >
      {list.isPending ? (
        <SkeletonTable columns={4} rows={4} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.data.length === 0 ? (
        <p className="empty-inline">No jobs{status ? ' with this status' : ''}.</p>
      ) : (
        <>
          <table className="table compact">
            <thead>
              <tr>
                <th scope="col">Job</th>
                <th scope="col">Status</th>
                <th scope="col" className="num hide-sm">
                  Attempts
                </th>
                <th scope="col" className="num">
                  Run at
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((j) => (
                <tr key={j.id}>
                  <td>
                    <span className="primary-cell">{JOB_LABELS[j.type] ?? j.type}</span>
                    {j.lastError ? (
                      <span className="sub" style={{ color: 'var(--brick)' }}>
                        {j.lastError}
                      </span>
                    ) : (
                      <span className="sub mono">{j.type}</span>
                    )}
                  </td>
                  <td>
                    <span className="row">
                      <StatusPill status={j.status} />
                      {isOwner && j.status === 'dead' ? (
                        <Button
                          size="small"
                          variant="ghost"
                          busy={retry.isPending && retry.variables === j.id}
                          onClick={() => retry.mutate(j.id)}
                        >
                          Retry
                        </Button>
                      ) : null}
                    </span>
                  </td>
                  <td className="num hide-sm">
                    {j.attempts} / {j.maxAttempts}
                  </td>
                  <td className="num tnum" style={{ whiteSpace: 'nowrap' }}>
                    {f.shortDate(j.runAt)}
                    <span className="sub">{f.time(j.runAt)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pagination
            page={list.data.page}
            pageSize={list.data.pageSize}
            total={list.data.total}
            onPage={(p) => set({ jpage: String(p) })}
          />
        </>
      )}
    </Panel>
  );
}

function Webhooks() {
  const { f } = useSession();
  const { get, set } = useUrlState();
  const page = Math.max(1, Number(get('wpage') || 1));
  const list = useQuery({
    queryKey: ['ops-webhooks', page],
    queryFn: () => api<Paginated<WebhookEventView>>(`/ops/webhooks${qs({ page, pageSize: 15 })}`),
    placeholderData: keepPreviousData,
  });
  return (
    <Panel
      title="Payment events"
      sub="Every event received from the payment provider or simulator, including duplicates and ones ignored as out of order."
      flush
    >
      {list.isPending ? (
        <SkeletonTable columns={4} rows={4} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.data.length === 0 ? (
        <p className="empty-inline">No payment events yet.</p>
      ) : (
        <>
          <table className="table compact">
            <thead>
              <tr>
                <th scope="col">Event</th>
                <th scope="col">Result</th>
                <th scope="col" className="num hide-sm">
                  Deliveries
                </th>
                <th scope="col" className="num">
                  Received
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((w) => (
                <tr key={w.id}>
                  <td>
                    <span className="primary-cell mono" style={{ fontSize: 'var(--text-s)' }}>
                      {w.type}
                    </span>
                    <span className="sub">
                      {w.provider} · {w.eventId}
                    </span>
                  </td>
                  <td>
                    <StatusPill status={w.status} />
                    {w.statusReason ? <span className="sub">{w.statusReason}</span> : null}
                  </td>
                  <td className="num hide-sm">{w.deliveries}</td>
                  <td className="num tnum" style={{ whiteSpace: 'nowrap' }}>
                    {f.shortDate(w.receivedAt)}
                    <span className="sub">{f.time(w.receivedAt)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pagination
            page={list.data.page}
            pageSize={list.data.pageSize}
            total={list.data.total}
            onPage={(p) => set({ wpage: String(p) })}
          />
        </>
      )}
    </Panel>
  );
}

function SystemView() {
  useTitle('System and demo');
  return (
    <div className="stack-l">
      <PageHeader
        title="System and demo"
        meta="Integrations, the demo clock, and what the background worker is doing."
      />
      <DemoClock />
      <Jobs />
      <Webhooks />
      <p className="xsmall muted row" style={{ gap: 6 }}>
        <Clock size={12} aria-hidden /> Times shown in the studio timezone, using the studio clock.
      </p>
    </div>
  );
}

export default function SystemPage() {
  return (
    <Suspense fallback={<SkeletonTable columns={3} />}>
      <SystemView />
    </Suspense>
  );
}
