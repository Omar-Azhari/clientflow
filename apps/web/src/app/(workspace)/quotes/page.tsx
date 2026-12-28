'use client';

import type { Paginated, QuoteSummary } from '@clientflow/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { FileText, Search } from 'lucide-react';
import Link from 'next/link';
import { Suspense } from 'react';
import { Pagination } from '@/components/common/pagination';
import { Button, LinkButton } from '@/components/ui/button';
import { Input } from '@/components/ui/field';
import { PageHeader, useTitle } from '@/components/ui/page';
import { EmptyState, ErrorState, SkeletonTable } from '@/components/ui/states';
import { QuotePill } from '@/components/ui/status';
import { api, qs } from '@/lib/api';
import { pluralise } from '@/lib/format';
import { useSession } from '@/lib/session';
import { useDebouncedSearch, useUrlState } from '@/lib/url-state';

const TABS = [
  { value: 'open', label: 'Open' },
  { value: 'draft', label: 'Drafts' },
  { value: 'sent', label: 'Sent' },
  { value: 'accepted', label: 'Accepted' },
  { value: 'expired', label: 'Expired' },
  { value: 'declined', label: 'Declined' },
  { value: '', label: 'All' },
];

function QuotesView() {
  useTitle('Quotes');
  const { f } = useSession();
  const { get, set } = useUrlState();
  const [q, setQ] = useDebouncedSearch();
  const status = get('status') === 'all' ? '' : get('status') || 'open';
  const page = Math.max(1, Number(get('page') || 1));
  const params = { status: status || undefined, q: get('q'), page, pageSize: 25 };
  const list = useQuery({
    queryKey: ['quotes', params],
    queryFn: () => api<Paginated<QuoteSummary>>(`/quotes${qs(params)}`),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="content">
      <PageHeader
        title="Quotes"
        meta={list.data ? pluralise(list.data.total, 'quote') : '\u00a0'}
        actions={<LinkButton href="/enquiries">New quote from an enquiry</LinkButton>}
      />
      <div className="tabs" role="tablist" aria-label="Quote status" style={{ marginBottom: 16 }}>
        {TABS.map((t) => (
          <button
            key={t.label}
            role="tab"
            aria-selected={status === t.value}
            onClick={() => set({ status: t.value || 'all' })}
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
            placeholder="Search number, title, client"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search quotes"
          />
        </div>
      </div>
      {list.isPending ? (
        <SkeletonTable columns={6} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.data.length === 0 ? (
        <div className="panel">
          {get('q') ? (
            <EmptyState
              icon={<Search />}
              title="No quotes match"
              actions={<Button onClick={() => (setQ(''), set({ q: null }))}>Clear search</Button>}
            >
              Try the quote number, for example NS-Q0012.
            </EmptyState>
          ) : (
            <EmptyState
              icon={<FileText />}
              title={status === 'open' ? 'No open quotes' : 'Nothing here'}
              actions={<LinkButton href="/enquiries">Go to enquiries</LinkButton>}
            >
              Quotes start from an enquiry, so the client and event details come with them.
            </EmptyState>
          )}
        </div>
      ) : (
        <div className="table-wrap" aria-busy={list.isFetching || undefined}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Quote</th>
                <th scope="col">Client</th>
                <th scope="col">Status</th>
                <th scope="col" className="hide-sm">
                  Sent
                </th>
                <th scope="col" className="hide-md">
                  Expires
                </th>
                <th scope="col" className="num">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((x) => {
                const soon =
                  x.effectiveStatus === 'sent' && x.expiresAt && (f.daysFromToday(x.expiresAt) ?? 99) <= 3;
                return (
                  <tr key={x.id}>
                    <td>
                      <Link href={`/quotes/${x.id}`} className="primary-cell">
                        <span className="mono">{x.reference}</span>{' '}
                        <span className="muted">v{x.currentVersion}</span>
                      </Link>
                      <span className="sub">{x.title}</span>
                    </td>
                    <td>{x.client.name}</td>
                    <td>
                      <QuotePill status={x.effectiveStatus} />
                    </td>
                    <td className="hide-sm nowrap">
                      {x.sentAt ? f.shortDate(x.sentAt) : <span className="muted">—</span>}
                    </td>
                    <td className="hide-md nowrap" style={{ color: soon ? 'var(--brick)' : undefined }}>
                      {x.expiresAt && (x.status === 'sent' || x.status === 'expired') ? (
                        f.relativeDay(x.expiresAt)
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="num">
                      {f.money(x.totalMinor, x.currency)}
                      {x.depositMinor ? (
                        <span className="sub">{f.money(x.depositMinor, x.currency)} deposit</span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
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

export default function QuotesPage() {
  return (
    <Suspense
      fallback={
        <div className="content">
          <SkeletonTable columns={6} />
        </div>
      }
    >
      <QuotesView />
    </Suspense>
  );
}
