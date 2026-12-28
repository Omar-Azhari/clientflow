'use client';

import type { InvoiceDetail } from '@clientflow/shared';
import { useQuery } from '@tanstack/react-query';
import { Ban, Banknote, BellRing, Ellipsis, Printer, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Timeline } from '@/components/common/timeline';
import { InvoiceDocument } from '@/components/documents/invoice';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Modal } from '@/components/ui/dialog';
import { Checkbox, Field, FormError, Input, MoneyInput, Select } from '@/components/ui/field';
import { Menu, MenuItem } from '@/components/ui/menu';
import { PageHeader, Panel, useTitle } from '@/components/ui/page';
import { ErrorState, ReadOnlyNote, SkeletonPanel } from '@/components/ui/states';
import { AttemptPill, InvoicePill } from '@/components/ui/status';
import { api } from '@/lib/api';
import { fromLocalInput, toLocalInput } from '@/lib/format';
import { K, useApiMutation } from '@/lib/mutations';
import { useSession } from '@/lib/session';

const METHODS: Record<string, string> = {
  bank_transfer: 'Bank transfer',
  cash: 'Cash',
  card_terminal: 'Card terminal',
  other: 'Other',
  card: 'Card',
  simulated_card: 'Card (simulated)',
};

function PaymentModal({
  invoice,
  open,
  onClose,
}: {
  invoice: InvoiceDetail;
  open: boolean;
  onClose: () => void;
}) {
  const { org, now, f } = useSession();
  const [amount, setAmount] = useState<number | null>(invoice.outstandingMinor);
  const [method, setMethod] = useState('bank_transfer');
  const [receivedAt, setReceivedAt] = useState('');
  const [reference, setReference] = useState('');
  const [receipt, setReceipt] = useState(true);
  useEffect(() => {
    if (open) {
      setAmount(invoice.outstandingMinor);
      setReceivedAt(toLocalInput(new Date(now()), org.timezone));
      setReference('');
    }
  }, [open, invoice.outstandingMinor, org.timezone, now]);
  const tooMuch = amount !== null && amount > invoice.outstandingMinor;
  const record = useApiMutation(
    () =>
      api(`/invoices/${invoice.id}/payments`, {
        method: 'POST',
        body: {
          amountMinor: amount,
          method,
          receivedAt: fromLocalInput(receivedAt, org.timezone),
          reference: reference.trim() || null,
          sendReceipt: receipt,
        },
      }),
    {
      invalidate: [
        K.invoice(invoice.id),
        K.invoices,
        K.today,
        K.reports,
        K.outbox,
        ...(invoice.enquiryId ? [K.enquiry(invoice.enquiryId)] : []),
      ],
      success: 'Payment recorded',
      errorTitle: false,
      onSuccess: onClose,
    },
  );
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Record a payment"
      subtitle={`${invoice.reference} · ${invoice.client.name}`}
      onSubmit={() => {
        if (amount && !tooMuch && receivedAt) record.mutate();
      }}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={record.isPending} disabled={!amount || tooMuch}>
            Record payment
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field
          label={`Amount (${invoice.currency})`}
          error={tooMuch ? 'More than is outstanding.' : null}
          hint={`${f.money(invoice.outstandingMinor, invoice.currency)} outstanding`}
        >
          <MoneyInput value={amount} onChange={setAmount} currency={invoice.currency} />
        </Field>
        <Field label="Method">
          <Select value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="bank_transfer">Bank transfer</option>
            <option value="cash">Cash</option>
            <option value="card_terminal">Card terminal</option>
            <option value="other">Other</option>
          </Select>
        </Field>
        <Field label="Received" hint={org.timezone.replace(/_/g, ' ')}>
          <Input type="datetime-local" value={receivedAt} onChange={(e) => setReceivedAt(e.target.value)} />
        </Field>
        <Field label="Reference" optional>
          <Input
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            maxLength={120}
            placeholder="Bank reference"
          />
        </Field>
        <div className="span-2">
          <Checkbox
            label="Email the client a receipt"
            checked={receipt}
            onChange={(e) => setReceipt(e.target.checked)}
          />
        </div>
        <p className="span-2 xsmall muted">
          Record only money you have actually received. Payments recorded here are marked as manual in reports
          and the audit log.
        </p>
        <div className="span-2">
          <FormError error={record.error} />
        </div>
      </div>
    </Modal>
  );
}

export default function InvoicePage() {
  const { id } = useParams<{ id: string }>();
  const { f, canWrite } = useSession();
  const [payOpen, setPayOpen] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const query = useQuery({ queryKey: K.invoice(id), queryFn: () => api<InvoiceDetail>(`/invoices/${id}`) });
  const inv = query.data;
  useTitle(inv ? `${inv.reference} · ${inv.client.name}` : 'Invoice');
  const keys = [
    K.invoice(id),
    K.invoices,
    K.today,
    K.reports,
    ...(inv?.enquiryId ? [K.enquiry(inv.enquiryId)] : []),
  ];
  const remind = useApiMutation(() => api(`/invoices/${id}/remind`, { method: 'POST' }), {
    invalidate: [...keys, K.outbox],
    success: 'Reminder queued in the outbox',
    errorTitle: 'Reminder not sent',
  });
  const issue = useApiMutation(() => api(`/invoices/${id}/issue`, { method: 'POST' }), {
    invalidate: [...keys, K.outbox],
    success: 'Invoice issued',
    errorTitle: 'Not issued',
  });
  const voidIt = useApiMutation(
    (reason: string) => api(`/invoices/${id}/void`, { method: 'POST', body: { reason } }),
    { invalidate: keys, success: 'Invoice voided', errorTitle: false, onSuccess: () => setVoidOpen(false) },
  );

  if (query.isPending) {
    return (
      <div className="content">
        <div className="columns">
          <SkeletonPanel lines={10} />
          <SkeletonPanel lines={5} />
        </div>
      </div>
    );
  }
  if (query.error || !inv)
    return (
      <div className="content">
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      </div>
    );

  const review = inv.attempts.filter((a) => a.needsReview);
  const open = inv.status === 'issued';
  return (
    <div className="content">
      <PageHeader
        crumbs={[
          { href: '/invoices', label: 'Invoices' },
          ...(inv.enquiryId
            ? [{ href: `/enquiries/${inv.enquiryId}`, label: inv.booking?.title ?? 'Enquiry' }]
            : []),
        ]}
        title={<span className="mono">{inv.reference}</span>}
        status={<InvoicePill status={inv.displayStatus} />}
        meta={
          <span className="row-wrap" style={{ gap: '2px 12px' }}>
            <Link href={`/clients/${inv.client.id}`}>{inv.client.name}</Link>
            <span>{inv.kind === 'deposit' ? 'Deposit' : inv.kind === 'balance' ? 'Balance' : 'Invoice'}</span>
            {inv.dueAt && inv.status !== 'paid' && inv.status !== 'void' ? (
              <span style={{ color: inv.displayStatus === 'overdue' ? 'var(--brick)' : undefined }}>
                Due {f.date(inv.dueAt)}
              </span>
            ) : null}
            {inv.paidAt ? <span>Paid {f.date(inv.paidAt)}</span> : null}
          </span>
        }
        actions={
          <>
            {!canWrite ? <ReadOnlyNote /> : null}
            <Button icon={<Printer />} onClick={() => window.print()}>
              Print
            </Button>
            {canWrite && (open || inv.status === 'draft') ? (
              <Menu trigger={(p) => <Button icon={<Ellipsis />} label="More actions" {...p} />}>
                {(close) => (
                  <>
                    {open ? (
                      <MenuItem icon={<BellRing />} onSelect={() => (close(), remind.mutate())}>
                        Send a payment reminder
                      </MenuItem>
                    ) : null}
                    <MenuItem
                      icon={<Ban />}
                      danger
                      disabled={inv.amountPaidMinor > 0}
                      onSelect={() => (close(), setVoidOpen(true))}
                    >
                      Void invoice
                    </MenuItem>
                  </>
                )}
              </Menu>
            ) : null}
            {canWrite && inv.status === 'draft' ? (
              <Button variant="primary" onClick={() => issue.mutate()} busy={issue.isPending}>
                Issue invoice
              </Button>
            ) : null}
            {canWrite && open ? (
              <Button variant="primary" icon={<Banknote />} onClick={() => setPayOpen(true)}>
                Record payment
              </Button>
            ) : null}
          </>
        }
      />

      {review.length ? (
        <div className="notice danger" role="alert" style={{ marginBottom: 16 }}>
          <TriangleAlert aria-hidden />
          <span>
            {review.length === 1
              ? 'A payment attempt needs review'
              : `${review.length} payment attempts need review`}
            : {review[0]!.reviewReason}. The invoice was not marked paid. Check the provider dashboard before
            recording anything by hand.
          </span>
        </div>
      ) : null}
      {inv.status === 'void' ? (
        <div className="notice" style={{ marginBottom: 16 }}>
          Voided {f.date(inv.voidedAt)}: {inv.voidReason}
        </div>
      ) : null}

      <div className="columns doc-layout">
        <div className="print-target">
          <InvoiceDocument invoice={inv} f={f} />
        </div>
        <div className="stack-l no-print">
          <Panel
            title="Payments"
            sub={inv.payments.length ? `${f.money(inv.amountPaidMinor, inv.currency)} received` : undefined}
            flush
          >
            {inv.payments.length ? (
              <ul className="list-rows small">
                {inv.payments.map((p) => (
                  <li key={p.id} className="spread">
                    <span>
                      <span className="tnum" style={{ fontWeight: 500 }}>
                        {f.money(p.amountMinor, p.currency)}
                      </span>
                      <span className="muted" style={{ display: 'block' }}>
                        {METHODS[p.method] ?? p.method} · {f.dateTime(p.receivedAt)}
                        {p.reference ? ` · ${p.reference}` : ''}
                      </span>
                    </span>
                    <span className="xsmall muted">
                      {p.isSynthetic ? 'Simulated' : p.provider === 'manual' ? 'Manual' : 'Stripe'}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty-inline">No payments yet.</p>
            )}
          </Panel>
          <Panel title="Online payment attempts" flush>
            {inv.attempts.length ? (
              <ul className="list-rows small">
                {inv.attempts.map((a) => (
                  <li key={a.id} className="spread" style={{ alignItems: 'flex-start' }}>
                    <span style={{ minWidth: 0 }}>
                      <span className="tnum">{f.money(a.amountMinor, a.currency)}</span>
                      <span className="muted" style={{ display: 'block' }}>
                        {a.provider === 'simulator' ? 'Simulator' : 'Stripe test mode'} · started{' '}
                        {f.dateTime(a.createdAt)}
                      </span>
                      {a.failureReason ? (
                        <span style={{ display: 'block', color: 'var(--brick)' }}>{a.failureReason}</span>
                      ) : null}
                      {a.needsReview ? (
                        <span style={{ display: 'block', color: 'var(--brick)' }}>
                          Needs review: {a.reviewReason}
                        </span>
                      ) : null}
                    </span>
                    <AttemptPill status={a.status} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty-inline">The client has not tried to pay online.</p>
            )}
          </Panel>
          <Panel title="History">
            <Timeline entries={inv.history} />
          </Panel>
        </div>
      </div>
      <PaymentModal invoice={inv} open={payOpen} onClose={() => setPayOpen(false)} />
      <ConfirmDialog
        open={voidOpen}
        onClose={() => setVoidOpen(false)}
        title={`Void ${inv.reference}?`}
        body="The invoice stays on record with its number, marked void, and can no longer be paid. This cannot be undone; issue a new invoice if you need to bill again."
        confirmLabel="Void invoice"
        danger
        busy={voidIt.isPending}
        error={voidIt.error}
        reason={{
          label: 'Reason',
          required: true,
          minLength: 3,
          placeholder: 'Booking cancelled before the deposit was paid',
        }}
        onConfirm={(r) => voidIt.mutate(r)}
      />
    </div>
  );
}
