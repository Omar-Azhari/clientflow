'use client';

import type { PortalInvoice, PortalQuote, PortalView } from '@clientflow/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarDays,
  CircleCheck,
  Clock,
  CreditCard,
  Link2Off,
  MapPin,
  Printer,
  TriangleAlert,
} from 'lucide-react';
import { useParams, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { ProposalDocument } from '@/components/documents/proposal';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/dialog';
import { Field, FormError, Input, Textarea } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { api, isApiError, type ApiError } from '@/lib/api';
import { createFormatter, type Formatter } from '@/lib/format';

const portalKey = (token: string) => ['portal', token] as const;

function useAction<T>(fn: () => Promise<T>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const run = async (): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (err) {
      setError(isApiError(err) ? err : null);
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return { run, busy, error, setError };
}

function AcceptBox({
  token,
  quote,
  studio,
  f,
}: {
  token: string;
  quote: PortalQuote;
  studio: string;
  f: Formatter;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const accept = useAction(() =>
    api<PortalView>(`/portal/${token}/quotes/${quote.id}/accept`, {
      method: 'POST',
      body: { version: quote.version, contentHash: quote.contentHash, signerName: name.trim(), confirm },
    }),
  );
  const decline = useAction(() =>
    api<PortalView>(`/portal/${token}/quotes/${quote.id}/decline`, {
      method: 'POST',
      body: { reason: reason.trim() || undefined },
    }),
  );
  const nameError = touched && name.trim().length < 2 ? 'Type your full name.' : null;
  const confirmError = touched && !confirm ? 'Tick the box to confirm.' : null;
  const changed =
    accept.error &&
    (accept.error.code === 'CONTENT_CHANGED' ||
      accept.error.code === 'VERSION_CHANGED' ||
      accept.error.status === 409);

  return (
    <section className="accept-box" aria-labelledby={`accept-${quote.id}`}>
      <h3 id={`accept-${quote.id}`}>Accept this proposal</h3>
      <p className="small ink-2">
        {quote.depositMinor > 0 && quote.depositMinor < quote.totalMinor
          ? `Accepting reserves your date with ${studio}. A deposit of ${f.money(quote.depositMinor, quote.currency)} is then invoiced, and you can pay it here.`
          : `Accepting confirms the booking with ${studio}. An invoice is then issued, and you can pay it here.`}{' '}
        You can accept until {f.date(quote.expiresAt)}.
      </p>
      <form
        className="stack"
        style={{ marginTop: 16 }}
        onSubmit={async (e) => {
          e.preventDefault();
          setTouched(true);
          if (name.trim().length < 2 || !confirm) return;
          const view = await accept.run();
          if (view) {
            client.setQueryData(portalKey(token), view);
            toast.success(
              'Proposal accepted',
              `${studio} will confirm your booking and send the first invoice.`,
            );
          } else {
            void client.invalidateQueries({ queryKey: portalKey(token) });
          }
        }}
        noValidate
      >
        <Field label="Your full name" error={nameError}>
          <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={120} />
        </Field>
        <label className="check" style={{ alignItems: 'flex-start' }}>
          <input
            type="checkbox"
            checked={confirm}
            onChange={(e) => setConfirm(e.target.checked)}
            aria-invalid={Boolean(confirmError) || undefined}
            aria-describedby={`statement-${quote.id}`}
          />
          <span id={`statement-${quote.id}`} className="small">
            {quote.confirmationText}
          </span>
        </label>
        {confirmError ? (
          <p className="small" style={{ color: 'var(--brick)' }} role="alert">
            {confirmError}
          </p>
        ) : null}
        {changed ? (
          <div className="notice warn" role="alert">
            <TriangleAlert aria-hidden />
            <span>
              {accept.error?.message} The page has been refreshed with the latest version; please review it
              before accepting.
            </span>
          </div>
        ) : (
          <FormError error={accept.error} />
        )}
        <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
          <Button type="button" variant="ghost" onClick={() => setDeclineOpen(true)}>
            Decline
          </Button>
          <Button type="submit" variant="primary" busy={accept.busy} icon={<CircleCheck />}>
            Accept proposal
          </Button>
        </div>
      </form>
      <Modal
        open={declineOpen}
        onClose={() => setDeclineOpen(false)}
        title="Decline this proposal?"
        subtitle={`${studio} will be told you are not going ahead. You will not be able to accept this version afterwards.`}
        onSubmit={async () => {
          const view = await decline.run();
          if (view) {
            client.setQueryData(portalKey(token), view);
            setDeclineOpen(false);
          }
        }}
        footer={
          <>
            <Button onClick={() => setDeclineOpen(false)}>Keep it open</Button>
            <Button type="submit" variant="danger" busy={decline.busy}>
              Decline proposal
            </Button>
          </>
        }
      >
        <div className="stack">
          <Field label="Anything you would like them to know?" optional>
            <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
          </Field>
          <FormError error={decline.error} />
        </div>
      </Modal>
    </section>
  );
}

function QuoteSection({
  token,
  view,
  quote,
  f,
}: {
  token: string;
  view: PortalView;
  quote: PortalQuote;
  f: Formatter;
}) {
  const studio = view.organization.displayName;
  if (quote.state === 'revising') {
    return (
      <div className="portal-card">
        <div className="portal-card-head">
          <div>
            <div className="title">{quote.title}</div>
            <div className="small muted">{quote.reference}</div>
          </div>
        </div>
        <div className="portal-card-body small ink-2">
          {studio} is updating this proposal. You will get a new email when the revised version is ready to
          review.
        </div>
      </div>
    );
  }
  const doc = (
    <ProposalDocument
      f={f}
      data={{
        studio: {
          name: studio,
          email: view.organization.email,
          phone: view.organization.phone,
          address: view.organization.address,
          taxRegistration: view.organization.taxRegistration,
          brandColor: view.organization.brandColor,
        },
        clientName: view.client.name,
        reference: quote.reference,
        version: quote.version,
        title: quote.title,
        issuedAt: quote.sentAt,
        expiresAt: quote.expiresAt,
        eventDate: view.project.eventDate,
        venue: view.project.venue,
        items: quote.items,
        currency: quote.currency,
        subtotalMinor: quote.subtotalMinor,
        discountMinor: quote.discountMinor,
        taxMinor: quote.taxMinor,
        totalMinor: quote.totalMinor,
        depositMinor: quote.depositMinor,
        balanceMinor: quote.balanceMinor,
        depositDueDays: quote.depositDueDays,
        rules: quote.rules,
        notesToClient: quote.notesToClient,
        terms: quote.terms,
        stamp:
          quote.state === 'expired'
            ? { label: 'Expired', kind: 'void' }
            : quote.state === 'declined'
              ? { label: 'Declined', kind: 'void' }
              : null,
      }}
    />
  );
  return (
    <div className="stack">
      {quote.state === 'accepted' && quote.acceptance ? (
        <div className="notice ok">
          <CircleCheck aria-hidden />
          <span>
            Accepted by {quote.acceptance.signerName} on {f.dateTime(quote.acceptance.acceptedAt)} (version{' '}
            {quote.acceptance.version}). Thank you.
          </span>
        </div>
      ) : null}
      {quote.state === 'expired' ? (
        <div className="notice warn">
          <Clock aria-hidden />
          <span>
            This proposal expired on {f.date(quote.expiresAt)}. Contact {studio} if you would still like to go
            ahead.
          </span>
        </div>
      ) : null}
      {quote.state === 'declined' ? (
        <div className="notice">You declined this proposal. Contact {studio} if you change your mind.</div>
      ) : null}
      {doc}
      {quote.state === 'open' ? <AcceptBox token={token} quote={quote} studio={studio} f={f} /> : null}
    </div>
  );
}

function InvoiceCard({
  token,
  invoice,
  f,
  provider,
  taxLine,
  emphasis = true,
}: {
  token: string;
  invoice: PortalInvoice;
  f: Formatter;
  provider: 'simulator' | 'stripe';
  taxLine: string;
  emphasis?: boolean;
}) {
  const pay = useAction(() =>
    api<{ attemptId: string; redirectUrl: string }>(`/portal/${token}/invoices/${invoice.id}/checkout`, {
      method: 'POST',
    }),
  );
  const payable =
    invoice.outstandingMinor > 0 &&
    (invoice.displayStatus === 'issued' ||
      invoice.displayStatus === 'overdue' ||
      invoice.displayStatus === 'partially_paid');
  const status =
    invoice.displayStatus === 'paid'
      ? { text: 'Paid', tone: 'ok' }
      : invoice.displayStatus === 'overdue'
        ? { text: `Overdue since ${f.shortDate(invoice.dueAt)}`, tone: 'warn' }
        : invoice.displayStatus === 'void'
          ? { text: 'Cancelled', tone: '' }
          : { text: invoice.dueAt ? `Due ${f.date(invoice.dueAt)}` : 'Due on receipt', tone: '' };
  const kind = invoice.kind === 'deposit' ? 'Deposit' : invoice.kind === 'balance' ? 'Balance' : 'Invoice';
  return (
    <article className="portal-card" aria-label={`${kind} invoice ${invoice.reference}`}>
      <div className="portal-card-head">
        <div>
          <div className="title">{kind}</div>
          <div className="small muted">
            {invoice.reference} ·{' '}
            <span
              style={{
                color:
                  status.tone === 'warn' ? 'var(--brick)' : status.tone === 'ok' ? 'var(--olive)' : undefined,
              }}
            >
              {status.text}
            </span>
          </div>
        </div>
        <div>
          <div className="portal-amount">{f.money(invoice.totalMinor, invoice.currency)}</div>
          {invoice.amountPaidMinor > 0 && invoice.outstandingMinor > 0 ? (
            <div className="xsmall muted" style={{ textAlign: 'right' }}>
              {f.money(invoice.outstandingMinor, invoice.currency)} left to pay
            </div>
          ) : null}
        </div>
      </div>
      <div className="portal-card-body stack-s">
        <ul className="small ink-2 stack-s">
          {invoice.items.map((it, i) => (
            <li key={i} className="spread">
              <span>{it.description}</span>
              <span className="tnum">{f.money(it.lineTotalMinor, invoice.currency)}</span>
            </li>
          ))}
          <li className="spread muted xsmall">
            <span>{taxLine}</span>
            <span className="tnum">{f.money(invoice.taxMinor, invoice.currency)}</span>
          </li>
        </ul>
        {invoice.payments.length ? (
          <ul className="xsmall muted">
            {invoice.payments.map((p, i) => (
              <li key={i}>
                Received {f.money(p.amountMinor, invoice.currency)} on {f.date(p.receivedAt)} by{' '}
                {p.method.replace(/_/g, ' ')}
                {p.isSynthetic ? ' (simulated)' : ''}
              </li>
            ))}
          </ul>
        ) : null}
        {invoice.pendingAttempt?.status === 'pending' ? (
          <p className="notice">
            <Clock aria-hidden />
            <span>
              A payment was started and has not finished. If you completed it, it will show here shortly;
              otherwise you can try again.
            </span>
          </p>
        ) : null}
        <FormError error={pay.error} />
        {payable ? (
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Button
              variant={emphasis ? 'primary' : 'secondary'}
              icon={<CreditCard />}
              busy={pay.busy}
              onClick={async () => {
                const r = await pay.run();
                if (r) window.location.assign(r.redirectUrl);
              }}
            >
              Pay {f.money(invoice.outstandingMinor, invoice.currency)}
            </Button>
          </div>
        ) : null}
        {payable && provider === 'simulator' ? (
          <p className="xsmall muted" style={{ textAlign: 'right' }}>
            Demo checkout: no real card is charged.
          </p>
        ) : null}
      </div>
    </article>
  );
}

function LinkProblem({ error }: { error: unknown }) {
  const gone = isApiError(error) && error.status === 410;
  const notFound = isApiError(error) && error.status === 404;
  return (
    <main className="portal">
      <div className="portal-wrap" style={{ paddingTop: 96, maxWidth: 520 }}>
        <div className="state-icon">{gone || notFound ? <Link2Off /> : <TriangleAlert />}</div>
        <h1
          style={{
            fontFamily: 'var(--font-serif)',
            fontWeight: 400,
            fontSize: '1.75rem',
            margin: '16px 0 8px',
          }}
        >
          {gone
            ? 'This link no longer works'
            : notFound
              ? 'We could not find this page'
              : 'Something went wrong'}
        </h1>
        <p className="ink-2">
          {gone
            ? (error as ApiError).message
            : notFound
              ? 'Check that you opened the whole link from your email. Links are private and cannot be guessed.'
              : isApiError(error) && error.status === 0
                ? error.message
                : 'Please try again in a moment.'}
        </p>
        {!gone && !notFound ? (
          <Button style={{ marginTop: 16 }} onClick={() => window.location.reload()}>
            Try again
          </Button>
        ) : null}
      </div>
    </main>
  );
}

function Portal() {
  const { token } = useParams<{ token: string }>();
  const search = useSearchParams();
  const returned = search.get('payment') ? search.get('result') : null;
  const query = useQuery({
    queryKey: portalKey(token),
    queryFn: () => api<PortalView>(`/portal/${token}`),
    retry: (count, err) => !(isApiError(err) && (err.status === 404 || err.status === 410)) && count < 2,
    refetchInterval: (q) =>
      q.state.data?.invoices.some((i) => i.pendingAttempt?.status === 'pending') && returned ? 2500 : false,
  });
  const view = query.data;
  useEffect(() => {
    if (view) document.title = `${view.project.title} · ${view.organization.displayName}`;
  }, [view]);
  const f = useMemo(
    () =>
      view
        ? createFormatter(
            view.organization.timezone,
            view.quotes[0]?.currency ?? view.invoices[0]?.currency ?? 'AUD',
            view.organization.locale,
          )
        : null,
    [view],
  );

  if (query.isPending) {
    return (
      <main className="portal">
        <div className="portal-wrap stack-l">
          <Skeleton height={28} width="40%" />
          <Skeleton height={44} width="80%" />
          <Skeleton height={320} />
        </div>
      </main>
    );
  }
  if (query.error || !view || !f) return <LinkProblem error={query.error} />;

  const o = view.organization;
  const open = view.quotes.filter((q) => q.state !== 'declined' || view.quotes.length === 1);
  const unpaid = view.invoices.filter((i) => i.outstandingMinor > 0 && i.displayStatus !== 'void');
  const rules = view.quotes.find((q) => q.rules)?.rules;
  const taxLine = rules
    ? rules.taxMode === 'inclusive'
      ? `Includes ${rules.taxLabel}`
      : rules.taxLabel
    : 'Tax';
  return (
    <main
      className="portal"
      style={{ ['--brand' as string]: o.brandColor, ['--portal-brand' as string]: o.brandColor }}
    >
      <header className="portal-top">
        <div className="portal-top-inner">
          <span className="portal-brand">{o.displayName}</span>
          <span className="row small">
            {o.email ? <a href={`mailto:${o.email}`}>{o.email}</a> : null}
            <Button
              size="small"
              variant="ghost"
              icon={<Printer />}
              label="Print"
              onClick={() => window.print()}
              className="hide-sm"
            />
          </span>
        </div>
      </header>
      <div className="portal-wrap">
        {view.paymentProvider === 'simulator' ? (
          <p className="sim-banner" style={{ marginBottom: 20 }}>
            <TriangleAlert aria-hidden />
            <span>Demonstration portal. Payments here are simulated and no card details are collected.</span>
          </p>
        ) : null}
        {returned === 'success' ? (
          <div className="notice ok" role="status" style={{ marginBottom: 20 }}>
            <CircleCheck aria-hidden />
            <span>
              {unpaid.some((i) => i.pendingAttempt?.status === 'pending')
                ? 'Payment received by the provider. Confirming with the studio…'
                : 'Thank you. Your payment is recorded below.'}
            </span>
          </div>
        ) : returned === 'cancelled' ? (
          <div className="notice" role="status" style={{ marginBottom: 20 }}>
            Payment cancelled. Nothing was charged; you can try again below.
          </div>
        ) : null}
        <section className="portal-hero">
          <div className="greet">Hi {view.client.name.split(/\s|&/)[0]},</div>
          <h1>{view.project.title}</h1>
          <div className="facts">
            {view.project.eventDate ? (
              <span className="row">
                <CalendarDays size={15} aria-hidden /> {f.calendarDate(view.project.eventDate)}
              </span>
            ) : null}
            {view.project.venue ? (
              <span className="row">
                <MapPin size={15} aria-hidden /> {view.project.venue}
              </span>
            ) : null}
          </div>
          {o.intro ? <p className="intro">{o.intro}</p> : null}
        </section>

        {unpaid.length && !view.quotes.some((q) => q.state === 'open') ? (
          <section className="portal-section" aria-labelledby="pay-h" style={{ marginTop: 0 }}>
            <h2 id="pay-h">To pay</h2>
            {unpaid.map((i, n) => (
              <InvoiceCard
                key={i.id}
                token={token}
                invoice={i}
                f={f}
                provider={view.paymentProvider}
                taxLine={taxLine}
                emphasis={n === 0}
              />
            ))}
          </section>
        ) : null}

        {view.booking ? (
          <section className="portal-section" aria-labelledby="booking-h">
            <h2 id="booking-h">Your booking</h2>
            <div className="portal-card">
              <div className="portal-card-head">
                <div>
                  <div className="title">{f.date(view.booking.startsAt)}</div>
                  <div className="small ink-2">
                    {f.timeRange(view.booking.startsAt, view.booking.endsAt, view.booking.timezone)}
                    {view.booking.venue ? ` · ${view.booking.venue}` : ''}
                  </div>
                </div>
                <span
                  className="small"
                  style={{ color: view.booking.status === 'cancelled' ? 'var(--brick)' : 'var(--olive)' }}
                >
                  {view.booking.status === 'cancelled'
                    ? 'Cancelled'
                    : view.booking.status === 'completed'
                      ? 'Completed'
                      : 'Confirmed'}
                </span>
              </div>
            </div>
          </section>
        ) : null}

        {open.length ? (
          <section className="portal-section" aria-labelledby="proposal-h">
            <h2 id="proposal-h">{open.length > 1 ? 'Proposals' : 'Proposal'}</h2>
            <div className="stack-l">
              {open.map((q) => (
                <QuoteSection key={q.id} token={token} view={view} quote={q} f={f} />
              ))}
            </div>
          </section>
        ) : null}

        {view.invoices.length &&
        (unpaid.length < view.invoices.length || view.quotes.some((q) => q.state === 'open')) ? (
          <section className="portal-section" aria-labelledby="inv-h">
            <h2 id="inv-h">Invoices</h2>
            {view.invoices
              .filter((i) => !unpaid.includes(i) || view.quotes.some((q) => q.state === 'open'))
              .map((i) => (
                <InvoiceCard
                  key={i.id}
                  token={token}
                  invoice={i}
                  f={f}
                  provider={view.paymentProvider}
                  taxLine={taxLine}
                  emphasis={false}
                />
              ))}
          </section>
        ) : null}

        <footer className="portal-foot">
          <p>
            This private page was prepared for {view.client.name} by {o.displayName}. The link expires{' '}
            {f.date(view.expiresAt)}; do not share it.
          </p>
          {o.taxRegistration ? <p>{o.taxRegistration}</p> : null}
          <p style={{ marginTop: 8 }}>Runs on ClientFlow.</p>
        </footer>
      </div>
    </main>
  );
}

export default function PortalPage() {
  return (
    <Suspense fallback={<main className="portal" />}>
      <Portal />
    </Suspense>
  );
}
