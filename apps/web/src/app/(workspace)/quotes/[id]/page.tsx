'use client';

import { type QuoteDetail, type SendQuoteResult } from '@clientflow/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, CircleCheck, Ellipsis, Eye, Pencil, Printer, Send, X } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { CopyField } from '@/components/common/timeline';
import { ProposalDocument, type ProposalData } from '@/components/documents/proposal';
import { ConvertDrawer } from '@/components/quotes/convert';
import { buildDraft, QuoteEditor, stateFromQuote, type EditorState } from '@/components/quotes/editor';
import { Button, LinkButton } from '@/components/ui/button';
import { ConfirmDialog, Modal } from '@/components/ui/dialog';
import { Field, FormError, Input } from '@/components/ui/field';
import { Menu, MenuItem } from '@/components/ui/menu';
import { PageHeader, Panel, Segmented, useTitle } from '@/components/ui/page';
import { ErrorState, ReadOnlyNote, SkeletonPanel } from '@/components/ui/states';
import { InvoicePill, QuotePill } from '@/components/ui/status';
import { api, isApiError } from '@/lib/api';
import { K, useApiMutation } from '@/lib/mutations';
import { useSession } from '@/lib/session';

function defaultExpiry(zone: string, days = 14): string {
  const d = new Date(Date.now() + days * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function SendModal({
  quote,
  open,
  onClose,
  reissue,
}: {
  quote: QuoteDetail;
  open: boolean;
  onClose: () => void;
  reissue?: boolean;
}) {
  const { org, f } = useSession();
  const [expiresOn, setExpiresOn] = useState('');
  const [result, setResult] = useState<SendQuoteResult | null>(null);
  useEffect(() => {
    if (open) {
      setResult(null);
      const current = quote.version.expiresAt
        ? new Intl.DateTimeFormat('en-CA', {
            timeZone: org.timezone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
          }).format(new Date(quote.version.expiresAt))
        : '';
      setExpiresOn(
        !reissue && current && current > defaultExpiry(org.timezone, 0)
          ? current
          : defaultExpiry(org.timezone, org.quoteValidityDays),
      );
    }
  }, [open, reissue, quote.version.expiresAt, org.timezone, org.quoteValidityDays]);
  const send = useApiMutation(
    () =>
      api<SendQuoteResult>(`/quotes/${quote.id}/${reissue ? 'reissue' : 'send'}`, {
        method: 'POST',
        body: { expiresOn },
      }),
    {
      invalidate: [K.quote(quote.id), K.quotes, K.enquiry(quote.enquiryId), K.enquiries, K.today, K.outbox],
      success: reissue ? 'Quote reissued' : `Quote ${quote.reference} sent`,
      errorTitle: false,
      onSuccess: (r) => setResult(r),
    },
  );
  const tooSoon = expiresOn && expiresOn < defaultExpiry(org.timezone, 0);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        result
          ? 'Sent'
          : reissue
            ? `Reissue ${quote.reference}`
            : `Send ${quote.reference} v${quote.currentVersion}`
      }
      subtitle={
        result ? undefined : `To ${quote.client.name}. The email contains a private link to the proposal.`
      }
      onSubmit={() => {
        if (result) onClose();
        else if (!tooSoon) send.mutate();
      }}
      footer={
        result ? (
          <>
            <LinkButton href="/automations?tab=outbox" variant="ghost">
              View email in outbox
            </LinkButton>
            <Button type="submit" variant="primary">
              Done
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button
              type="submit"
              variant="primary"
              icon={<Send />}
              busy={send.isPending}
              disabled={Boolean(tooSoon)}
            >
              {reissue ? 'Reissue' : 'Send quote'}
            </Button>
          </>
        )
      }
    >
      {result ? (
        <div className="stack">
          <p className="notice ok">
            The email is queued in the outbox{result.quote.status === 'sent' ? '' : ''}. In this demo, email
            is previewed, not delivered; you can share the link directly.
          </p>
          <Field
            label="Client link"
            hint={`Expires ${f.date(result.quote.expiresAt)}. Shown once; links can be revoked from the enquiry.`}
          >
            <CopyField value={result.portalUrl} label="Client portal link" />
          </Field>
          <p className="small">
            <a href={result.portalUrl} target="_blank" rel="noreferrer">
              Open the client view in a new tab
            </a>
          </p>
        </div>
      ) : (
        <div className="stack">
          <Field
            label="Valid until"
            error={tooSoon ? 'Choose today or a later date.' : null}
            hint="The client can accept until the end of this day, studio time."
          >
            <Input type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} required />
          </Field>
          <dl className="dl small">
            <dt>Total</dt>
            <dd className="tnum">{f.money(quote.version.totalMinor, quote.currency)}</dd>
            {quote.version.depositMinor > 0 ? (
              <>
                <dt>Deposit</dt>
                <dd className="tnum">{f.money(quote.version.depositMinor, quote.currency)}</dd>
              </>
            ) : null}
            <dt>Items</dt>
            <dd>{quote.version.items.length}</dd>
          </dl>
          {reissue ? (
            <p className="small muted">
              The same version is sent again with a new expiry and a new link. Older links stop working.
            </p>
          ) : (
            <p className="small muted">
              After sending, this version is locked. Editing creates a new version, and the client sees “being
              revised” until you send it.
            </p>
          )}
          <FormError error={send.error} />
        </div>
      )}
    </Modal>
  );
}

function AcceptanceRecord({ quote }: { quote: QuoteDetail }) {
  const { f } = useSession();
  const a = quote.acceptance;
  if (!a) return null;
  return (
    <Panel title="Acceptance record" sub={`Version ${a.version}`}>
      <div className="stack-s small">
        <dl className="dl">
          <dt>Accepted by</dt>
          <dd>{a.signerName}</dd>
          <dt>When</dt>
          <dd>{f.dateTime(a.acceptedAt)}</dd>
          <dt>Content hash</dt>
          <dd className="mono xsmall" style={{ wordBreak: 'break-all' }}>
            {a.contentHash}
          </dd>
        </dl>
        <blockquote className="quote-block">{a.confirmationText}</blockquote>
        <p className="xsmall muted">
          A typed name and checkbox recorded by ClientFlow. This is a record of the client’s online
          acceptance, not a verified electronic signature or a legal contract.
        </p>
      </div>
    </Panel>
  );
}

function QuoteBuilder() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const router = useRouter();
  const client = useQueryClient();
  const { org, f, canWrite } = useSession();
  const query = useQuery({ queryKey: K.quote(id), queryFn: () => api<QuoteDetail>(`/quotes/${id}`) });
  const q = query.data;
  useTitle(q ? `${q.reference} · ${q.title}` : 'Quote');

  const [state, setState] = useState<EditorState | null>(null);
  const [loadedVersion, setLoadedVersion] = useState<number | null>(null);
  const [revising, setRevising] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [mobileTab, setMobileTab] = useState<'edit' | 'preview'>('edit');
  const [sendOpen, setSendOpen] = useState(false);
  const [reissueOpen, setReissueOpen] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [convertOpen, setConvertOpen] = useState(params.get('convert') === '1');
  const [stale, setStale] = useState(false);
  const skipReset = useRef(false);

  useEffect(() => {
    if (!q) return;
    if (skipReset.current) {
      skipReset.current = false;
      return;
    }
    if (loadedVersion === null || (!dirty && (q.currentVersion !== loadedVersion || !state))) {
      setState(stateFromQuote(q, org.timezone));
      setLoadedVersion(q.currentVersion);
      setStale(false);
    } else if (dirty && q.currentVersion !== loadedVersion) {
      setStale(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const built = useMemo(() => (state ? buildDraft(state, org) : null), [state, org]);
  const editable = Boolean(
    q && canWrite && (q.status === 'draft' || revising) && q.status !== 'accepted' && q.status !== 'declined',
  );

  const save = useApiMutation(
    () =>
      api<QuoteDetail>(`/quotes/${id}/draft`, {
        method: 'PUT',
        body: { ...built!.body, expectedVersion: loadedVersion ?? undefined },
      }),
    {
      errorTitle: false,
      onSuccess: (fresh) => {
        skipReset.current = true;
        client.setQueryData(K.quote(id), fresh);
        setLoadedVersion(fresh.currentVersion);
        setDirty(false);
        setRevising(false);
        void client.invalidateQueries({ queryKey: K.quotes });
        void client.invalidateQueries({ queryKey: K.enquiry(fresh.enquiryId) });
      },
      success: (fresh) =>
        fresh.currentVersion !== loadedVersion ? `Saved as version ${fresh.currentVersion}` : 'Draft saved',
    },
  );
  const decline = useApiMutation(
    (reason: string) =>
      api(`/quotes/${id}/decline`, { method: 'POST', body: { reason: reason || undefined } }),
    {
      invalidate: [K.quote(id), K.quotes, K.enquiry(q?.enquiryId ?? ''), K.enquiries],
      success: 'Recorded as declined',
      errorTitle: false,
      onSuccess: () => setDeclineOpen(false),
    },
  );

  if (query.isPending || (q && !state)) {
    return (
      <div className="content wide">
        <div className="builder">
          <SkeletonPanel lines={8} />
          <SkeletonPanel lines={10} />
        </div>
      </div>
    );
  }
  if (query.error || !q || !state || !built)
    return (
      <div className="content">
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      </div>
    );

  const onChange = (s: EditorState) => {
    setState(s);
    setDirty(true);
  };
  const calc = built.calc;
  const preview: ProposalData = {
    studio: q.organization,
    clientName: q.client.name,
    reference: q.reference,
    version: q.currentVersion,
    title: state.title,
    issuedAt: q.version.sentAt,
    expiresAt: state.expiresOn ? `${state.expiresOn}T12:00:00Z` : null,
    eventDate: q.enquiry.eventDate,
    venue: q.enquiry.venue,
    items: built.items.map((it, i) => ({ ...it, lineTotalMinor: calc?.lines[i]?.lineTotalMinor ?? 0 })),
    currency: q.currency,
    subtotalMinor: calc?.subtotalMinor ?? 0,
    discountMinor: calc?.discountMinor ?? 0,
    taxMinor: calc?.taxMinor ?? 0,
    totalMinor: calc?.totalMinor ?? 0,
    depositMinor: calc?.depositMinor ?? 0,
    balanceMinor: calc?.balanceMinor ?? 0,
    depositDueDays: Number(state.depositDueDays) || 0,
    rules: editable
      ? { taxLabel: org.taxLabel, taxRateBps: org.taxRateBps, taxMode: org.taxMode }
      : q.version.rules,
    notesToClient: state.notesToClient.trim() || null,
    terms: state.terms.trim() || null,
    stamp:
      q.status === 'draft'
        ? { label: 'Draft', kind: 'draft' }
        : q.effectiveStatus === 'expired'
          ? { label: 'Expired', kind: 'void' }
          : q.status === 'declined'
            ? { label: 'Declined', kind: 'void' }
            : null,
  };
  // The preview calendar date for expiry is a date, not an instant: show it as written.
  const previewF = {
    ...f,
    date: (v: unknown) =>
      typeof v === 'string' && v.endsWith('T12:00:00Z')
        ? f.calendarDate(v.slice(0, 10))
        : f.date(v as string),
  } as typeof f;

  const versionConflict = isApiError(save.error) && save.error.code === 'VERSION_CHANGED';
  const canSend = q.status === 'draft' && !dirty && q.version.items.length > 0;
  const status = <QuotePill status={q.effectiveStatus} />;

  const actions = !canWrite ? (
    <>
      <ReadOnlyNote />
      <Button icon={<Printer />} onClick={() => window.print()}>
        Print
      </Button>
    </>
  ) : (
    <>
      {dirty ? <span className="unsaved">Unsaved changes</span> : null}
      <Menu trigger={(p) => <Button icon={<Ellipsis />} label="More actions" {...p} />}>
        {(close) => (
          <>
            <MenuItem icon={<Printer />} onSelect={() => (close(), window.print())}>
              Print or save as PDF
            </MenuItem>
            {q.status === 'sent' || q.status === 'expired' ? (
              <MenuItem icon={<Send />} onSelect={() => (close(), setReissueOpen(true))}>
                Reissue with a new expiry
              </MenuItem>
            ) : null}
            {q.status === 'sent' || q.status === 'expired' ? (
              <MenuItem icon={<X />} danger onSelect={() => (close(), setDeclineOpen(true))}>
                Record a decline
              </MenuItem>
            ) : null}
          </>
        )}
      </Menu>
      {editable ? (
        <>
          {revising && !dirty ? <Button onClick={() => setRevising(false)}>Cancel revision</Button> : null}
          <Button
            onClick={() => built.body && save.mutate()}
            busy={save.isPending}
            disabled={!dirty || !built.body}
          >
            {q.status === 'draft' ? 'Save draft' : `Save as v${q.currentVersion + 1}`}
          </Button>
          {q.status === 'draft' ? (
            <Button
              variant="primary"
              icon={<Send />}
              disabled={!canSend}
              onClick={() => setSendOpen(true)}
              title={
                dirty
                  ? 'Save your changes first'
                  : q.version.items.length
                    ? undefined
                    : 'Add at least one item'
              }
            >
              Send
            </Button>
          ) : null}
        </>
      ) : q.status === 'accepted' ? (
        q.booking ? (
          <LinkButton
            href={`/calendar?booking=${q.booking.id}&date=${String(q.booking.startsAt).slice(0, 10)}`}
            icon={<CalendarDays />}
          >
            View booking
          </LinkButton>
        ) : (
          <Button variant="primary" icon={<CalendarDays />} onClick={() => setConvertOpen(true)}>
            Convert to booking
          </Button>
        )
      ) : q.status === 'sent' || q.status === 'expired' ? (
        <Button variant="primary" icon={<Pencil />} onClick={() => setRevising(true)}>
          Revise
        </Button>
      ) : null}
    </>
  );

  return (
    <div className="content wide">
      <PageHeader
        crumbs={[
          { href: '/quotes', label: 'Quotes' },
          { href: `/enquiries/${q.enquiryId}`, label: q.enquiry.title },
        ]}
        title={
          <>
            <span className="mono" style={{ fontWeight: 500 }}>
              {q.reference}
            </span>{' '}
            <span className="muted" style={{ fontWeight: 400 }}>
              v{q.currentVersion}
            </span>
          </>
        }
        status={status}
        meta={
          <span className="row-wrap" style={{ gap: '2px 12px' }}>
            <Link href={`/clients/${q.client.id}`}>{q.client.name}</Link>
            {q.sentAt ? <span>Sent {f.shortDate(q.sentAt)}</span> : <span>Not sent yet</span>}
            {q.expiresAt && (q.status === 'sent' || q.status === 'expired') ? (
              <span>
                {q.effectiveStatus === 'expired' ? 'Expired' : 'Expires'} {f.date(q.expiresAt)}
              </span>
            ) : null}
            {q.acceptedAt ? <span>Accepted {f.date(q.acceptedAt)}</span> : null}
          </span>
        }
        actions={actions}
      />

      {stale || versionConflict ? (
        <div className="notice warn" role="alert" style={{ marginBottom: 16 }}>
          <span className="grow">
            This quote was changed in another window or by a teammate. Your edits are kept here, but saving is
            blocked until you reload.
          </span>
          <Button
            size="small"
            onClick={() => {
              setDirty(false);
              setLoadedVersion(null);
              save.reset();
              void query.refetch().then((r) => {
                if (r.data) {
                  setState(stateFromQuote(r.data, org.timezone));
                  setLoadedVersion(r.data.currentVersion);
                  setStale(false);
                }
              });
            }}
          >
            Discard mine and reload
          </Button>
        </div>
      ) : null}
      {revising && q.status !== 'draft' ? (
        <div className="notice" style={{ marginBottom: 16 }}>
          Saving creates version {q.currentVersion + 1}. Until you send it, the client’s link says the
          proposal is being revised and cannot be accepted.
        </div>
      ) : null}
      {q.status === 'declined' ? (
        <div className="notice" style={{ marginBottom: 16 }}>
          Declined {f.date(q.declinedAt)}
          {q.declinedReason ? `: ${q.declinedReason}` : ''}.
        </div>
      ) : null}

      <div className="mobile-only" style={{ marginBottom: 12 }}>
        {editable ? (
          <Segmented
            label="Show"
            value={mobileTab}
            onChange={(v) => setMobileTab(v as 'edit' | 'preview')}
            options={[
              { value: 'edit', label: 'Edit', icon: <Pencil /> },
              { value: 'preview', label: 'Preview', icon: <Eye /> },
            ]}
          />
        ) : null}
      </div>

      <div className="builder" data-mobile-tab={editable ? mobileTab : undefined}>
        {editable ? (
          <div className="builder-edit">
            <QuoteEditor state={state} onChange={onChange} built={built} />
            <FormError error={versionConflict ? null : save.error} />
          </div>
        ) : (
          <div className="stack-l builder-edit">
            <AcceptanceRecord quote={q} />
            {q.invoices.length ? (
              <Panel title="Invoices" flush>
                <table className="table compact">
                  <tbody>
                    {q.invoices.map((i) => (
                      <tr key={i.id}>
                        <td>
                          <Link href={`/invoices/${i.id}`} className="mono primary-cell">
                            {i.reference}
                          </Link>
                          <span className="sub">
                            {i.kind === 'deposit' ? 'Deposit' : i.kind === 'balance' ? 'Balance' : 'Invoice'}
                          </span>
                        </td>
                        <td>
                          <InvoicePill status={i.displayStatus} />
                        </td>
                        <td className="num">{f.money(i.totalMinor, i.currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Panel>
            ) : null}
            <Panel title="Versions" flush>
              <ul className="list-rows small">
                {q.versions.map((v) => (
                  <li key={v.version} className="spread">
                    <span>
                      Version {v.version}
                      <span className="muted" style={{ display: 'block' }}>
                        {v.sentAt
                          ? `Sent ${f.dateTime(v.sentAt)}`
                          : `Created ${f.shortDate(v.createdAt)}, not sent`}
                      </span>
                    </span>
                    <span className="tnum">{f.money(v.totalMinor, q.currency)}</span>
                  </li>
                ))}
              </ul>
            </Panel>
            {q.status === 'accepted' && !q.booking && canWrite ? (
              <div className="notice ok">
                <CircleCheck aria-hidden />
                <span>
                  Accepted. Convert it to a booking to reserve the date and issue the deposit and balance
                  invoices.
                </span>
              </div>
            ) : null}
          </div>
        )}
        <div className="builder-preview" aria-label="Client preview">
          <div className="preview-label xsmall muted">What the client sees</div>
          <ProposalDocument data={preview} f={editable ? previewF : f} />
        </div>
      </div>

      <SendModal quote={q} open={sendOpen} onClose={() => setSendOpen(false)} />
      <SendModal quote={q} open={reissueOpen} onClose={() => setReissueOpen(false)} reissue />
      <ConvertDrawer
        quote={q}
        open={convertOpen}
        onClose={() => {
          setConvertOpen(false);
          if (params.get('convert')) router.replace(`/quotes/${id}`);
        }}
      />
      <ConfirmDialog
        open={declineOpen}
        onClose={() => setDeclineOpen(false)}
        title="Record a decline"
        body="Use this when the client declines by phone or email. The client’s link stops accepting this quote."
        confirmLabel="Record decline"
        danger
        busy={decline.isPending}
        error={decline.error}
        reason={{ label: 'Reason', placeholder: 'Budget, chose another studio…' }}
        onConfirm={(r) => decline.mutate(r)}
      />
    </div>
  );
}

export default function QuotePage() {
  return (
    <Suspense
      fallback={
        <div className="content">
          <SkeletonPanel lines={8} />
        </div>
      }
    >
      <QuoteBuilder />
    </Suspense>
  );
}
