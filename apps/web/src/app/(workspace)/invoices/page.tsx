'use client';

import type { InvoiceSummary, Paginated } from '@clientflow/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Download, Receipt, Search, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { Suspense } from 'react';
import { Pagination } from '@/components/common/pagination';
import { Button, LinkButton } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/field';
import { PageHeader, useTitle } from '@/components/ui/page';
import { EmptyState, ErrorState, SkeletonTable } from '@/components/ui/states';
import { InvoicePill } from '@/components/ui/status';
import { api, qs } from '@/lib/api';
import { pluralise } from '@/lib/format';
import { useSession } from '@/lib/session';
import { useDebouncedSearch, useUrlState } from '@/lib/url-state';

const TABS = [
  { value: 'unpaid', label: 'Unpaid' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'part_paid', label: 'Part paid' },
  { value: 'paid', label: 'Paid' },
  { value: 'draft', label: 'Drafts' },
  { value: 'void', label: 'Void' },
  { value: '', label: 'All' },
];

function InvoicesView() {
  useTitle('Invoices');
  const { f } = useSession();
  const { get, set } = useUrlState();
  const [q, setQ] = useDebouncedSearch();
  const status = get('status') === 'all' ? '' : get('status') || 'unpaid';
  const kind = get('kind');
  const sort = get('sort') || (status === 'paid' || status === 'void' ? 'number_desc' : 'due_asc');
  const page = Math.max(1, Number(get('page') || 1));
  const params = { status: status || undefined, kind, q: get('q'), sort, page, pageSize: 25 };
  const list = useQuery({
    queryKey: ['invoices', params],
    queryFn: () =>
      api<Paginated<InvoiceSummary> & { totals?: { outstandingMinor: number } }>(`/invoices${qs(params)}`),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="content">
      <PageHeader
        title="Invoices"
        meta={list.data ? pluralise(list.data.total, 'invoice') : '\u00a0'}
        actions={
          <LinkButton href="/api/exports/invoices.csv" external icon={<Download />}>
            Export CSV
          </LinkButton>
        }
      />
      <div className="tabs" role="tablist" aria-label="Invoice status" style={{ marginBottom: 16 }}>
        {TABS.map((t) => (
          <button
            key={t.label}
            role="tab"
            aria-selected={status === t.value}
            onClick={() => set({ status: t.value || 'all', sort: null })}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="toolbar" role="search">
        <div className="search">
          <Search aria-hidden />
          <Input
            type="search"
            placeholder="Search number, client, title"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search invoices"
          />
        </div>
        <Select
          value={kind}
          onChange={(e) => set({ kind: e.target.value || null })}
          aria-label="Kind"
          style={{ width: 150 }}
        >
          <option value="">All kinds</option>
          <option value="deposit">Deposits</option>
          <option value="balance">Balances</option>
          <option value="standard">Standalone</option>
        </Select>
        <Select
          value={sort}
          onChange={(e) => set({ sort: e.target.value })}
          aria-label="Sort"
          style={{ width: 180, marginLeft: 'auto' }}
        >
          <option value="due_asc">Due soonest</option>
          <option value="number_desc">Newest number</option>
          <option value="outstanding_desc">Most outstanding</option>
          <option value="total_desc">Largest total</option>
        </Select>
      </div>
      {list.isPending ? (
        <SkeletonTable columns={6} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.data.length === 0 ? (
        <div className="panel">
          {get('q') || kind ? (
            <EmptyState
              icon={<Search />}
              title="No invoices match"
              actions={
                <Button onClick={() => (setQ(''), set({ q: null, kind: null }))}>Clear filters</Button>
              }
            >
              Try the invoice number or the client’s name.
            </EmptyState>
          ) : (
            <EmptyState
              icon={<Receipt />}
              title={
                status === 'unpaid'
                  ? 'Nothing waiting to be paid'
                  : status === 'overdue'
                    ? 'Nothing overdue'
                    : 'No invoices here'
              }
            >
              Deposit and balance invoices are issued when an accepted quote is converted to a booking.
            </EmptyState>
          )}
        </div>
      ) : (
        <div className="table-wrap" aria-busy={list.isFetching || undefined}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Invoice</th>
                <th scope="col">Client</th>
                <th scope="col">Status</th>
                <th scope="col" className="hide-sm">
                  Due
                </th>
                <th scope="col" className="num hide-md">
                  Total
                </th>
                <th scope="col" className="num">
                  Outstanding
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((i) => (
                <tr key={i.id}>
                  <td>
                    <Link href={`/invoices/${i.id}`} className="primary-cell mono">
                      {i.reference}
                    </Link>
                    <span className="sub">
                      {i.kind === 'deposit' ? 'Deposit' : i.kind === 'balance' ? 'Balance' : i.title}
                    </span>
                  </td>
                  <td>{i.client.name}</td>
                  <td>
                    <InvoicePill status={i.displayStatus} />
                  </td>
                  <td
                    className="hide-sm nowrap"
                    style={{ color: i.displayStatus === 'overdue' ? 'var(--brick)' : undefined }}
                  >
                    <span className="row" style={{ gap: 4 }}>
                      {i.displayStatus === 'overdue' ? (
                        <TriangleAlert size={13} aria-label="Overdue" />
                      ) : null}
                      {i.status === 'paid' ? (
                        <span className="muted">Paid {f.shortDate(i.paidAt)}</span>
                      ) : i.dueAt ? (
                        f.relativeDay(i.dueAt)
                      ) : (
                        '—'
                      )}
                    </span>
                  </td>
                  <td className="num hide-md">{f.money(i.totalMinor, i.currency)}</td>
                  <td className="num">
                    {i.status === 'void' ? (
                      <span className="muted">—</span>
                    ) : (
                      f.money(i.outstandingMinor, i.currency)
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pagination
            page={list.data.page}
            pageSize={list.data.pageSize}
            total={list.data.total}
            onPage={(p) => set({ page: String(p) })}
          />
        </div>
      )}
    </div>
  );
}

export default function InvoicesPage() {
  return (
    <Suspense
      fallback={
        <div className="content">
          <SkeletonTable columns={6} />
        </div>
      }
    >
      <InvoicesView />
    </Suspense>
  );
}
