'use client';

import type { ClientSummary, Paginated } from '@clientflow/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Download, Plus, Search, Users } from 'lucide-react';
import Link from 'next/link';
import { Suspense, useState } from 'react';
import { ClientDrawer } from '@/components/clients/client-form';
import { Pagination } from '@/components/common/pagination';
import { Button, LinkButton } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/field';
import { PageHeader, useTitle } from '@/components/ui/page';
import { EmptyState, ErrorState, SkeletonTable } from '@/components/ui/states';
import { api, qs } from '@/lib/api';
import { pluralise } from '@/lib/format';
import { useSession } from '@/lib/session';
import { useDebouncedSearch, useUrlState } from '@/lib/url-state';

function ClientsView() {
  useTitle('Clients');
  const { f, canWrite } = useSession();
  const { get, set } = useUrlState();
  const [q, setQ] = useDebouncedSearch();
  const [newOpen, setNewOpen] = useState(false);
  const status = (get('status') || 'active') as 'active' | 'archived' | 'all';
  const page = Math.max(1, Number(get('page') || 1));
  const params = { q: get('q'), status, page, pageSize: 25 };
  const list = useQuery({
    queryKey: ['clients', params],
    queryFn: () => api<Paginated<ClientSummary>>(`/clients${qs(params)}`),
    placeholderData: keepPreviousData,
  });
  return (
    <div className="content">
      <PageHeader
        title="Clients"
        meta={list.data ? pluralise(list.data.total, 'client') : '\u00a0'}
        actions={
          <>
            <LinkButton href="/api/exports/clients.csv" external icon={<Download />}>
              Export CSV
            </LinkButton>
            {canWrite ? (
              <Button variant="primary" icon={<Plus />} onClick={() => setNewOpen(true)}>
                New client
              </Button>
            ) : null}
          </>
        }
      />
      <div className="toolbar" role="search">
        <div className="search">
          <Search aria-hidden />
          <Input
            type="search"
            placeholder="Search name, email, phone, company"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search clients"
          />
        </div>
        <Select
          value={status}
          onChange={(e) => set({ status: e.target.value === 'active' ? null : e.target.value })}
          aria-label="Status"
          style={{ width: 150 }}
        >
          <option value="active">Active</option>
          <option value="archived">Archived</option>
          <option value="all">All</option>
        </Select>
      </div>
      {list.isPending ? (
        <SkeletonTable columns={5} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.data.length === 0 ? (
        <div className="panel">
          {get('q') ? (
            <EmptyState
              icon={<Search />}
              title="No clients match"
              actions={<Button onClick={() => (setQ(''), set({ q: null }))}>Clear search</Button>}
            >
              Search looks at names, email addresses, phone numbers and companies.
            </EmptyState>
          ) : (
            <EmptyState
              icon={<Users />}
              title="No clients yet"
              actions={
                canWrite ? (
                  <Button variant="primary" icon={<Plus />} onClick={() => setNewOpen(true)}>
                    Add a client
                  </Button>
                ) : undefined
              }
            >
              Clients are also created for you when you log a new enquiry.
            </EmptyState>
          )}
        </div>
      ) : (
        <div className="table-wrap" aria-busy={list.isFetching || undefined}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Client</th>
                <th scope="col" className="hide-sm">
                  Contact
                </th>
                <th scope="col" className="num hide-md">
                  Open enquiries
                </th>
                <th scope="col" className="num">
                  Billed
                </th>
                <th scope="col" className="num hide-sm">
                  Paid
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((c) => (
                <tr key={c.id}>
                  <td>
                    <Link href={`/clients/${c.id}`} className="primary-cell">
                      {c.name}
                    </Link>
                    <span className="sub">
                      {c.company && c.company !== c.name ? `${c.company} · ` : ''}since{' '}
                      {f.shortDate(c.createdAt)}
                      {c.archivedAt ? ' · archived' : ''}
                    </span>
                  </td>
                  <td className="hide-sm">
                    {c.email ?? <span className="muted">No email</span>}
                    {c.phone ? <span className="sub">{c.phone}</span> : null}
                  </td>
                  <td className="num hide-md">{c.openEnquiries || <span className="muted">—</span>}</td>
                  <td className="num">
                    {c.billedMinor ? f.money(c.billedMinor) : <span className="muted">—</span>}
                  </td>
                  <td className="num hide-sm">
                    {c.paidMinor ? f.money(c.paidMinor) : <span className="muted">—</span>}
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
      <ClientDrawer open={newOpen} onClose={() => setNewOpen(false)} />
    </div>
  );
}

export default function ClientsPage() {
  return (
    <Suspense
      fallback={
        <div className="content">
          <SkeletonTable columns={5} />
        </div>
      }
    >
      <ClientsView />
    </Suspense>
  );
}
