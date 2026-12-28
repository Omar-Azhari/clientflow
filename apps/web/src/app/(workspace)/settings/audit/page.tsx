'use client';

import type { AuditEventView, Paginated } from '@clientflow/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ScrollText } from 'lucide-react';
import Link from 'next/link';
import { Suspense } from 'react';
import { Pagination } from '@/components/common/pagination';
import { Select } from '@/components/ui/field';
import { PageHeader, useTitle } from '@/components/ui/page';
import { EmptyState, ErrorState, SkeletonTable } from '@/components/ui/states';
import { api, qs } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useUrlState } from '@/lib/url-state';

const ENTITY_TYPES: [string, string][] = [
  ['', 'Everything'],
  ['enquiry', 'Enquiries'],
  ['client', 'Clients'],
  ['quote', 'Quotes'],
  ['booking', 'Bookings'],
  ['invoice', 'Invoices and payments'],
  ['organization', 'Studio settings'],
  ['service', 'Services'],
  ['resource', 'People and rooms'],
  ['automation_rule', 'Automations'],
  ['email_template', 'Email templates'],
  ['membership', 'Team members'],
  ['invite', 'Invitations'],
  ['job', 'Background jobs'],
  ['system', 'Demo controls'],
];

function entityHref(e: AuditEventView): string | null {
  if (!e.entityId) return e.enquiryId ? `/enquiries/${e.enquiryId}` : null;
  switch (e.entityType) {
    case 'enquiry':
      return `/enquiries/${e.entityId}`;
    case 'client':
      return `/clients/${e.entityId}`;
    case 'quote':
      return `/quotes/${e.entityId}`;
    case 'invoice':
      return `/invoices/${e.entityId}`;
    case 'booking':
      return `/calendar?booking=${e.entityId}`;
    default:
      return e.enquiryId ? `/enquiries/${e.enquiryId}` : null;
  }
}

function AuditView() {
  useTitle('Audit log');
  const { f } = useSession();
  const { get, set } = useUrlState();
  const page = Math.max(1, Number(get('page') || 1));
  const params = { entityType: get('type') || undefined, page, pageSize: 50 };
  const list = useQuery({
    queryKey: ['audit', params],
    queryFn: () => api<Paginated<AuditEventView>>(`/settings/audit${qs(params)}`),
    placeholderData: keepPreviousData,
  });
  return (
    <div>
      <PageHeader
        title="Audit log"
        meta="Every change made in this studio, by whom and when. Entries cannot be edited or deleted."
      />
      <div className="toolbar">
        <Select
          value={get('type')}
          onChange={(e) => set({ type: e.target.value || null })}
          aria-label="Filter by area"
          style={{ width: 200 }}
        >
          {ENTITY_TYPES.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </Select>
        <span className="small muted">Times in {f.zone.replace(/_/g, ' ')}</span>
      </div>
      {list.isPending ? (
        <SkeletonTable columns={3} rows={10} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.data.length === 0 ? (
        <div className="panel">
          <EmptyState icon={<ScrollText />} title="No entries">
            Nothing has been recorded for this area yet.
          </EmptyState>
        </div>
      ) : (
        <div className="table-wrap" aria-busy={list.isFetching || undefined}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">What happened</th>
                <th scope="col" className="hide-sm">
                  Who
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((e) => {
                const href = entityHref(e);
                const keys = Object.keys(e.data ?? {});
                return (
                  <tr key={e.id}>
                    <td className="tnum" style={{ whiteSpace: 'nowrap', verticalAlign: 'top' }}>
                      {f.shortDate(e.createdAt)}
                      <span className="sub">{f.time(e.createdAt)}</span>
                    </td>
                    <td style={{ verticalAlign: 'top' }}>
                      {href ? (
                        <Link href={href} className="primary-cell">
                          {e.summary}
                        </Link>
                      ) : (
                        <span className="primary-cell">{e.summary}</span>
                      )}
                      <span className="sub mono">{e.action}</span>
                      {keys.length ? (
                        <details className="audit-data">
                          <summary className="xsmall">Details</summary>
                          <pre>{JSON.stringify(e.data, null, 2)}</pre>
                        </details>
                      ) : null}
                    </td>
                    <td className="hide-sm" style={{ verticalAlign: 'top' }}>
                      {e.actorLabel}
                      {e.actorType !== 'user' ? <span className="sub">{e.actorType}</span> : null}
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

export default function AuditPage() {
  return (
    <Suspense fallback={<SkeletonTable columns={3} rows={10} />}>
      <AuditView />
    </Suspense>
  );
}
