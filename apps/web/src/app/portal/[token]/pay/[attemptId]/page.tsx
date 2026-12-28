'use client';

import type { SimulatorCheckoutView } from '@clientflow/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, FlaskConical } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormError } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/states';
import { AttemptPill, StatusPill } from '@/components/ui/status';
import { api, isApiError, type ApiError } from '@/lib/api';
import { createFormatter } from '@/lib/format';

type Scenario = 'succeed' | 'fail' | 'expire' | 'duplicate' | 'reordered' | 'mismatch';

const SCENARIOS: { id: Scenario; label: string; detail: string; group: 'normal' | 'fault' }[] = [
  { id: 'succeed', label: 'Pay successfully', detail: 'One payment.succeeded event.', group: 'normal' },
  {
    id: 'fail',
    label: 'Card declined',
    detail: 'One payment.failed event. The invoice stays unpaid.',
    group: 'normal',
  },
  {
    id: 'expire',
    label: 'Abandon checkout',
    detail: 'checkout.expired. Nothing is charged.',
    group: 'normal',
  },
  {
    id: 'duplicate',
    label: 'Deliver the success event three times',
    detail: 'Same event twice, then a second event for the same payment. One payment must be recorded.',
    group: 'fault',
  },
  {
    id: 'reordered',
    label: 'Deliver events out of order',
    detail: 'succeeded arrives first, then stale processing and failed events. The invoice must stay paid.',
    group: 'fault',
  },
  {
    id: 'mismatch',
    label: 'Report the wrong amount',
    detail: 'A success event with an amount that does not match. Flagged for review, not marked paid.',
    group: 'fault',
  },
];

export default function SimulatorCheckout() {
  const { token, attemptId } = useParams<{ token: string; attemptId: string }>();
  const client = useQueryClient();
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState<Scenario | null>(null);
  const [ran, setRan] = useState<Scenario | null>(null);
  const key = ['sim', token, attemptId];
  const query = useQuery({
    queryKey: key,
    queryFn: () => api<SimulatorCheckoutView>(`/portal/${token}/payments/${attemptId}`),
    retry: false,
    refetchInterval: ran ? 1000 : false,
  });
  const v = query.data;
  const f = useMemo(() => createFormatter('UTC', v?.currency ?? 'AUD', 'en-AU'), [v?.currency]);
  const portal = `/portal/${token}`;
  const settled = v && v.status !== 'pending';

  const run = async (s: Scenario) => {
    setBusy(s);
    setError(null);
    try {
      const fresh = await api<SimulatorCheckoutView>(`/portal/${token}/payments/${attemptId}/simulate`, {
        method: 'POST',
        body: { scenario: s },
      });
      client.setQueryData(key, fresh);
      setRan(s);
    } catch (err) {
      setError(isApiError(err) ? err : null);
    } finally {
      setBusy(null);
    }
  };

  return (
    <main className="portal">
      <header className="portal-top">
        <div className="portal-top-inner">
          <span className="portal-brand">Payment simulator</span>
          <Link href={portal} className="row small">
            <ArrowLeft size={14} aria-hidden /> Back to the portal
          </Link>
        </div>
      </header>
      <div className="portal-wrap" style={{ maxWidth: 620 }}>
        <p className="sim-banner">
          <FlaskConical aria-hidden />
          <span>
            This is ClientFlow’s built-in payment simulator, not a real checkout. No card details are asked
            for and no money moves. Each button sends signed webhook events to the API exactly as a payment
            provider would.
          </span>
        </p>
        {query.isPending ? (
          <div className="stack" style={{ marginTop: 24 }}>
            <Skeleton height={28} width="50%" />
            <Skeleton height={200} />
          </div>
        ) : query.error || !v ? (
          <div style={{ marginTop: 24 }}>
            <h1
              className="portal-hero"
              style={{ fontFamily: 'var(--font-serif)', fontWeight: 400, fontSize: '1.5rem', border: 0 }}
            >
              Checkout not available
            </h1>
            <p className="ink-2">
              {isApiError(query.error) ? query.error.message : 'This checkout could not be loaded.'}
            </p>
          </div>
        ) : (
          <>
            <section className="portal-hero" style={{ marginTop: 24 }}>
              <div className="greet">
                {v.organizationName} · invoice {v.invoiceReference}
              </div>
              <h1>{f.money(v.amountMinor, v.currency)}</h1>
              <div className="facts">
                <span className="row">
                  Attempt status <AttemptPill status={v.status} />
                </span>
              </div>
              {v.failureReason ? <p className="intro">{v.failureReason}</p> : null}
            </section>

            {!settled ? (
              <section aria-labelledby="sim-h">
                <h2 id="sim-h" className="visually-hidden">
                  Choose an outcome
                </h2>
                <div className="sim-actions">
                  {SCENARIOS.filter((s) => s.group === 'normal').map((s) => (
                    <Button
                      key={s.id}
                      variant={s.id === 'succeed' ? 'primary' : 'secondary'}
                      busy={busy === s.id}
                      disabled={Boolean(busy)}
                      onClick={() => void run(s.id)}
                    >
                      <span>
                        {s.label}
                        <span className="d">{s.detail}</span>
                      </span>
                    </Button>
                  ))}
                </div>
                <h3 className="small" style={{ margin: '24px 0 8px', fontWeight: 600 }}>
                  Fault injection
                </h3>
                <p className="xsmall muted" style={{ marginBottom: 8 }}>
                  These show how the system behaves when a provider retries or delivers events late.
                </p>
                <div className="sim-actions">
                  {SCENARIOS.filter((s) => s.group === 'fault').map((s) => (
                    <Button
                      key={s.id}
                      busy={busy === s.id}
                      disabled={Boolean(busy)}
                      onClick={() => void run(s.id)}
                    >
                      <span>
                        {s.label}
                        <span className="d">{s.detail}</span>
                      </span>
                    </Button>
                  ))}
                </div>
              </section>
            ) : (
              <div className="row-wrap">
                <Button
                  variant="primary"
                  onClick={() =>
                    window.location.assign(
                      `${portal}?payment=${attemptId}&result=${v.status === 'succeeded' ? 'success' : 'cancelled'}`,
                    )
                  }
                >
                  Return to the portal
                </Button>
              </div>
            )}
            <FormError error={error} />

            <section className="portal-section" aria-labelledby="log-h">
              <h2 id="log-h">Webhook deliveries</h2>
              {v.deliveries.length ? (
                <div className="table-wrap">
                  <table className="table compact">
                    <thead>
                      <tr>
                        <th scope="col">Event</th>
                        <th scope="col">Result</th>
                        <th scope="col" className="num">
                          Deliveries
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {v.deliveries.map((d) => {
                        const [state, ...why] = d.status.split(': ');
                        return (
                          <tr key={d.eventId}>
                            <td>
                              <span className="mono small">{d.type}</span>
                              <span className="sub mono">{d.eventId}</span>
                            </td>
                            <td>
                              <StatusPill status={state ?? d.status} />
                              {why.length ? <span className="sub">{why.join(': ')}</span> : null}
                            </td>
                            <td className="num">{d.deliveries}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="empty-inline">No events sent yet.</p>
              )}
              {ran && (ran === 'duplicate' || ran === 'reordered') ? (
                <p className="xsmall muted" style={{ marginTop: 8 }}>
                  Later deliveries arrive over a few seconds; this list refreshes on its own.
                </p>
              ) : null}
            </section>
          </>
        )}
      </div>
    </main>
  );
}
