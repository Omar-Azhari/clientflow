'use client';

import type { ReportSummary } from '@clientflow/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { AlertTriangle, CircleCheck, Download } from 'lucide-react';
import { DateTime } from 'luxon';
import Link from 'next/link';
import { Suspense } from 'react';
import { MonthlyChart } from '@/components/reports/monthly-chart';
import { LinkButton } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/field';
import { PageHeader, Panel, Segmented, useTitle } from '@/components/ui/page';
import { ErrorState, SkeletonPanel } from '@/components/ui/states';
import { InvoicePill } from '@/components/ui/status';
import { api, qs } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useUrlState } from '@/lib/url-state';

const SOURCE_LABELS: Record<string, string> = {
  website: 'Website form',
  instagram: 'Instagram',
  referral: 'Referral',
  directory: 'Directory listing',
  email: 'Email',
  phone: 'Phone',
  other: 'Other',
};

function presetRange(preset: string, today: DateTime): { from: string; to: string } | null {
  const iso = (d: DateTime) => d.toISODate()!;
  switch (preset) {
    case 'month':
      return { from: iso(today.startOf('month')), to: iso(today) };
    case '3m':
      return { from: iso(today.minus({ months: 2 }).startOf('month')), to: iso(today) };
    case '6m':
      return { from: iso(today.minus({ months: 5 }).startOf('month')), to: iso(today) };
    case 'year':
      return { from: iso(today.startOf('year')), to: iso(today) };
    case 'last-year': {
      const ly = today.minus({ years: 1 });
      return { from: iso(ly.startOf('year')), to: iso(ly.endOf('year')) };
    }
    default:
      return null;
  }
}

function ReportsView() {
  useTitle('Reports');
  const { f, org, now } = useSession();
  const { get, set } = useUrlState();
  const today = DateTime.fromJSDate(now()).setZone(org.timezone).startOf('day');
  const preset = get('range') || '6m';
  const range = preset === 'custom' ? { from: get('from'), to: get('to') } : presetRange(preset, today)!;
  const view = get('view') === 'table' ? 'table' : 'chart';
  const validCustom = preset !== 'custom' || (range.from && range.to && range.from <= range.to);
  const query = useQuery({
    queryKey: ['reports', range],
    queryFn: () =>
      api<ReportSummary>(
        `/reports/summary${qs({ from: range.from || undefined, to: range.to || undefined })}`,
      ),
    placeholderData: keepPreviousData,
    enabled: Boolean(validCustom),
  });
  const r = query.data;
  const exportQs = qs({ from: range.from || undefined, to: range.to || undefined });
  const rows: { key: string; label: string; value: string; def: string; sub?: string }[] = r
    ? [
        {
          key: 'enquiriesReceived',
          label: 'Enquiries received',
          value: String(r.metrics.enquiriesReceived),
          def: r.definitions.enquiriesReceived!,
        },
        {
          key: 'enquiriesConverted',
          label: 'Converted to a booking',
          value: String(r.metrics.enquiriesConverted),
          sub:
            r.metrics.conversionRateBps === null
              ? undefined
              : `${(r.metrics.conversionRateBps / 100).toFixed(r.metrics.conversionRateBps % 100 ? 1 : 0)}% of received`,
          def: `${r.definitions.enquiriesConverted} ${r.definitions.conversionRate}`,
        },
        {
          key: 'bookedValue',
          label: 'Booked value',
          value: f.money(r.metrics.bookedValueMinor, r.currency),
          def: r.definitions.bookedValue!,
        },
        {
          key: 'collected',
          label: 'Collected',
          value: f.money(r.metrics.collectedMinor, r.currency),
          sub: r.metrics.collectedSyntheticMinor
            ? `${f.money(r.metrics.collectedSyntheticMinor, r.currency)} from simulated payments`
            : undefined,
          def: r.definitions.collected!,
        },
        {
          key: 'outstanding',
          label: 'Outstanding',
          value: f.money(r.metrics.outstandingMinor, r.currency),
          def: r.definitions.outstanding!,
        },
        {
          key: 'overdue',
          label: 'Overdue',
          value: f.money(r.metrics.overdueMinor, r.currency),
          def: r.definitions.overdue!,
        },
      ]
    : [];
  const recon = r?.reconciliation;
  const reconciles =
    recon &&
    !recon.mismatchedInvoices.length &&
    !recon.attemptsNeedingReview.length &&
    !recon.overpaidInvoices.length;
  const periodLabel = r
    ? `${f.date(r.from)} to ${f.date(DateTime.fromISO(String(r.to)).minus({ milliseconds: 1 }).toISO())}`
    : '\u00a0';

  return (
    <div className="content">
      <PageHeader title="Reports" meta={periodLabel} />
      <div className="toolbar" role="group" aria-label="Report period" style={{ alignItems: 'flex-end' }}>
        <Field label="Period">
          <Select
            value={preset}
            onChange={(e) => {
              const v = e.target.value;
              if (v === 'custom') {
                const cur = presetRange(preset, today);
                set({ range: 'custom', from: cur?.from ?? range.from, to: cur?.to ?? range.to });
              } else set({ range: v === '6m' ? null : v, from: null, to: null });
            }}
            style={{ width: 190 }}
          >
            <option value="month">This month</option>
            <option value="3m">Last 3 months</option>
            <option value="6m">Last 6 months</option>
            <option value="year">This year</option>
            <option value="last-year">Last year</option>
            <option value="custom">Custom dates</option>
          </Select>
        </Field>
        {preset === 'custom' ? (
          <>
            <Field label="From">
              <Input
                type="date"
                value={range.from}
                onChange={(e) => set({ from: e.target.value || null })}
                max={range.to || undefined}
              />
            </Field>
            <Field label="To" error={!validCustom ? 'Pick an end date on or after the start.' : null}>
              <Input
                type="date"
                value={range.to}
                onChange={(e) => set({ to: e.target.value || null })}
                min={range.from || undefined}
              />
            </Field>
          </>
        ) : null}
        <span className="grow" />
        <span className="small muted" style={{ paddingBottom: 8 }}>
          Dates in {org.timezone.replace(/_/g, ' ')}. Amounts in {r?.currency ?? org.currency}, tax included.
        </span>
      </div>

      {query.isPending ? (
        <div className="stack-l">
          <SkeletonPanel lines={6} />
          <SkeletonPanel lines={8} />
        </div>
      ) : query.error ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : r ? (
        <div className="stack-l" aria-busy={query.isFetching || undefined}>
          <Panel title="Summary" sub={`Generated ${f.dateTime(r.generatedAt)}`} flush>
            <table className="metric-ledger">
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key}>
                    <th scope="row">
                      {row.label}
                      {row.sub ? <span className="sub">{row.sub}</span> : null}
                    </th>
                    <td className="value">{row.value}</td>
                    <td className="def">{row.def}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>

          <Panel
            title="Booked and collected by month"
            actions={
              <Segmented
                label="Show as"
                value={view}
                onChange={(v) => set({ view: v === 'chart' ? null : v })}
                options={[
                  { value: 'chart', label: 'Chart' },
                  { value: 'table', label: 'Table' },
                ]}
              />
            }
          >
            {view === 'chart' ? (
              <div className="stack-s">
                <div className="chart-key" aria-hidden>
                  <span>
                    <i style={{ background: 'var(--chart-1)' }} /> Booked (proposals accepted)
                  </span>
                  <span>
                    <i style={{ background: 'var(--chart-2)' }} /> Collected (payments received)
                  </span>
                </div>
                <MonthlyChart months={r.monthly} f={f} />
              </div>
            ) : (
              <div className="table-wrap" style={{ border: 0 }}>
                <table className="table compact">
                  <thead>
                    <tr>
                      <th scope="col">Month</th>
                      <th scope="col" className="num">
                        Booked
                      </th>
                      <th scope="col" className="num">
                        Collected
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.monthly.map((m) => (
                      <tr key={m.month}>
                        <td>{m.label}</td>
                        <td className="num">{f.money(m.bookedMinor, r.currency)}</td>
                        <td className="num">{f.money(m.collectedMinor, r.currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">Total</th>
                      <td className="num" style={{ fontWeight: 600 }}>
                        {f.money(
                          r.monthly.reduce((s, m) => s + m.bookedMinor, 0),
                          r.currency,
                        )}
                      </td>
                      <td className="num" style={{ fontWeight: 600 }}>
                        {f.money(
                          r.monthly.reduce((s, m) => s + m.collectedMinor, 0),
                          r.currency,
                        )}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </Panel>

          <div className="columns even">
            <Panel title="Enquiries by source" sub="Same cohort as the summary" flush>
              {r.bySource.length ? (
                <table className="table compact">
                  <thead>
                    <tr>
                      <th scope="col">Source</th>
                      <th scope="col" className="num">
                        Received
                      </th>
                      <th scope="col" className="num">
                        Converted
                      </th>
                      <th scope="col" className="num">
                        Rate
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.bySource.map((s) => (
                      <tr key={s.source}>
                        <td>{SOURCE_LABELS[s.source] ?? s.source}</td>
                        <td className="num">{s.received}</td>
                        <td className="num">{s.converted}</td>
                        <td className="num">
                          {s.received ? `${Math.round((s.converted / s.received) * 100)}%` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="empty-inline">No enquiries in this period.</p>
              )}
            </Panel>
            <Panel title="Overdue invoices" sub="As of now" flush>
              {r.overdue.length ? (
                <table className="table compact">
                  <tbody>
                    {r.overdue.map((i) => (
                      <tr key={i.id}>
                        <td>
                          <Link href={`/invoices/${i.id}`} className="primary-cell mono">
                            {i.reference}
                          </Link>
                          <span className="sub">
                            {i.client.name} · due {f.shortDate(i.dueAt)}
                          </span>
                        </td>
                        <td>
                          <InvoicePill status={i.displayStatus} />
                        </td>
                        <td className="num">{f.money(i.outstandingMinor, i.currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="empty-inline">Nothing overdue.</p>
              )}
            </Panel>
          </div>

          {recon ? (
            <Panel title="Reconciliation" sub="Recorded paid amounts checked against the payments ledger">
              <div className="stack">
                {reconciles ? (
                  <p className="row small" style={{ alignItems: 'flex-start' }}>
                    <CircleCheck
                      size={16}
                      aria-hidden
                      style={{ color: 'var(--olive)', flex: 'none', marginTop: 2 }}
                    />
                    <span>
                      All {recon.invoicesChecked} invoices reconcile: each invoice’s paid amount equals the
                      sum of its ledger payments, no invoice is overpaid and no online payment is waiting for
                      review.
                    </span>
                  </p>
                ) : (
                  <p className="row small" style={{ alignItems: 'flex-start' }}>
                    <AlertTriangle
                      size={16}
                      aria-hidden
                      style={{ color: 'var(--brick)', flex: 'none', marginTop: 2 }}
                    />
                    <span>
                      {recon.invoicesChecked} invoices checked. Review the items below before relying on these
                      totals.
                    </span>
                  </p>
                )}
                {recon.mismatchedInvoices.length ? (
                  <section>
                    <h3 className="section-title">Paid amount differs from the ledger</h3>
                    <ul className="list-rows plain small">
                      {recon.mismatchedInvoices.map((m) => (
                        <li key={m.id} className="spread">
                          <Link href={`/invoices/${m.id}`} className="mono">
                            {m.reference}
                          </Link>
                          <span className="tnum">
                            recorded {f.money(m.recordedPaidMinor)} · ledger {f.money(m.ledgerPaidMinor)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}
                {recon.overpaidInvoices.length ? (
                  <section>
                    <h3 className="section-title">Overpaid</h3>
                    <ul className="list-rows plain small">
                      {recon.overpaidInvoices.map((m) => (
                        <li key={m.id} className="spread">
                          <Link href={`/invoices/${m.id}`} className="mono">
                            {m.reference}
                          </Link>
                          <span className="tnum">{f.money(m.overpaidMinor)} over</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}
                {recon.attemptsNeedingReview.length ? (
                  <section>
                    <h3 className="section-title">Online payments needing review</h3>
                    <ul className="list-rows plain small">
                      {recon.attemptsNeedingReview.map((a) => (
                        <li key={a.id} className="spread">
                          <span className="mono">{a.invoiceReference}</span>
                          <span className="muted">{a.reason ?? 'Needs review'}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}
              </div>
            </Panel>
          ) : null}

          <Panel
            title="Export"
            sub="CSV files for your accountant or spreadsheet. Invoices, payments and enquiries follow the period above."
          >
            <div className="row-wrap">
              <LinkButton href={`/api/exports/invoices.csv${exportQs}`} external icon={<Download />}>
                Invoices
              </LinkButton>
              <LinkButton href={`/api/exports/payments.csv${exportQs}`} external icon={<Download />}>
                Payments
              </LinkButton>
              <LinkButton href={`/api/exports/enquiries.csv${exportQs}`} external icon={<Download />}>
                Enquiries
              </LinkButton>
              <LinkButton href="/api/exports/clients.csv" external icon={<Download />}>
                Clients
              </LinkButton>
            </div>
          </Panel>
          <p className="xsmall muted">
            These figures come from your own records in ClientFlow. They are not accounting or tax reports.
          </p>
        </div>
      ) : (
        <div className="panel">
          <p className="empty-inline">Pick a valid period to see the report.</p>
        </div>
      )}
    </div>
  );
}

export default function ReportsPage() {
  return (
    <Suspense
      fallback={
        <div className="content">
          <SkeletonPanel lines={8} />
        </div>
      }
    >
      <ReportsView />
    </Suspense>
  );
}
