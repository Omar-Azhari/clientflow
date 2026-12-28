'use client';

import {
  ENQUIRY_SOURCES,
  ENQUIRY_SOURCE_LABELS,
  ENQUIRY_STAGES,
  ENQUIRY_STAGE_LABELS,
  type EnquiryListItem,
  type EnquirySource,
  type Paginated,
} from '@clientflow/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Inbox, Kanban, Plus, Rows3, Search, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { EnquiryBoard } from '@/components/enquiries/board';
import { NewEnquiryDrawer } from '@/components/enquiries/new-enquiry';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select } from '@/components/ui/field';
import { PageHeader, Segmented, useTitle } from '@/components/ui/page';
import { EmptyState, ErrorState, SkeletonTable } from '@/components/ui/states';
import { StagePill } from '@/components/ui/status';
import { api, qs } from '@/lib/api';
import { pluralise } from '@/lib/format';
import { useSession } from '@/lib/session';

const PAGE_SIZE = 25;

function useParamState() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const get = (k: string) => params.get(k) ?? '';
  const set = (next: Record<string, string | null>) => {
    const p = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === '') p.delete(k);
      else p.set(k, v);
    }
    if (!('page' in next)) p.delete('page');
    router.replace(`${pathname}${p.toString() ? `?${p}` : ''}`, { scroll: false });
  };
  return { get, set };
}

function EnquiriesView() {
  useTitle('Enquiries');
  const { f, canWrite } = useSession();
  const { get, set } = useParamState();
  const view = get('view') === 'board' ? 'board' : 'table';
  const stage = get('stage');
  const source = get('source');
  const followUpDue = get('followUpDue') === 'true';
  const sort = get('sort') || (followUpDue ? 'follow_up_asc' : 'created_desc');
  const page = Math.max(1, Number(get('page') || 1));
  const [q, setQ] = useState(get('q'));
  const [newOpen, setNewOpen] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => {
      if (q !== get('q')) set({ q: q || null });
    }, 300);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const stageFilter = stage === 'open' ? 'new,contacted,quoted,booked' : stage;
  const params =
    view === 'board'
      ? { view: 'board', q: get('q'), source }
      : {
          q: get('q'),
          stage: stageFilter,
          source,
          followUpDue: followUpDue ? 'true' : undefined,
          sort,
          page,
          pageSize: PAGE_SIZE,
        };
  const queryKey = ['enquiries', params] as const;
  const list = useQuery({
    queryKey,
    queryFn: () => api<Paginated<EnquiryListItem>>(`/enquiries${qs(params)}`),
    placeholderData: keepPreviousData,
  });
  const filtered = Boolean(get('q') || stage || source || followUpDue);
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;

  return (
    <div className="content" style={view === 'board' ? { maxWidth: 'none' } : undefined}>
      <PageHeader
        title="Enquiries"
        meta={
          list.data
            ? pluralise(
                list.data.total,
                view === 'board' ? 'card' : 'enquiry',
                view === 'board' ? 'cards' : 'enquiries',
              )
            : '\u00a0'
        }
        actions={
          <>
            <Segmented
              label="View"
              value={view}
              onChange={(v) => set({ view: v === 'board' ? 'board' : null })}
              options={[
                { value: 'table', label: 'Table', icon: <Rows3 /> },
                { value: 'board', label: 'Board', icon: <Kanban /> },
              ]}
            />
            {canWrite ? (
              <Button variant="primary" icon={<Plus />} onClick={() => setNewOpen(true)}>
                New enquiry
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
            placeholder="Search title, client, venue"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search enquiries"
          />
        </div>
        {view === 'table' ? (
          <Select
            value={stage}
            onChange={(e) => set({ stage: e.target.value || null })}
            aria-label="Stage"
            style={{ width: 160 }}
          >
            <option value="">All stages</option>
            <option value="open">Open (not closed)</option>
            {ENQUIRY_STAGES.map((s) => (
              <option key={s} value={s}>
                {ENQUIRY_STAGE_LABELS[s]}
              </option>
            ))}
          </Select>
        ) : null}
        <Select
          value={source}
          onChange={(e) => set({ source: e.target.value || null })}
          aria-label="Source"
          style={{ width: 160 }}
        >
          <option value="">All sources</option>
          {ENQUIRY_SOURCES.map((s) => (
            <option key={s} value={s}>
              {ENQUIRY_SOURCE_LABELS[s]}
            </option>
          ))}
        </Select>
        {view === 'table' ? (
          <>
            <Checkbox
              label="Follow-up due"
              checked={followUpDue}
              onChange={(e) => set({ followUpDue: e.target.checked ? 'true' : null })}
            />
            <Select
              value={sort}
              onChange={(e) => set({ sort: e.target.value })}
              aria-label="Sort"
              style={{ width: 180, marginLeft: 'auto' }}
            >
              <option value="created_desc">Newest first</option>
              <option value="activity_desc">Recent activity</option>
              <option value="event_asc">Event date</option>
              <option value="value_desc">Highest value</option>
              <option value="follow_up_asc">Follow-up due</option>
            </Select>
          </>
        ) : null}
      </div>

      {list.isPending ? (
        <SkeletonTable columns={6} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.data.length === 0 && view === 'table' ? (
        <div className="panel">
          {filtered ? (
            <EmptyState
              icon={<Search />}
              title="No enquiries match"
              actions={
                <Button
                  onClick={() => (setQ(''), set({ q: null, stage: null, source: null, followUpDue: null }))}
                >
                  Clear filters
                </Button>
              }
            >
              Try a different search or stage.
            </EmptyState>
          ) : (
            <EmptyState
              icon={<Inbox />}
              title="No enquiries yet"
              actions={
                canWrite ? (
                  <Button variant="primary" icon={<Plus />} onClick={() => setNewOpen(true)}>
                    Add your first enquiry
                  </Button>
                ) : undefined
              }
            >
              Log enquiries from your website, Instagram, email or phone. Paste an email and the details are
              filled in for you.
            </EmptyState>
          )}
        </div>
      ) : view === 'board' ? (
        <EnquiryBoard items={list.data.data} queryKey={queryKey} />
      ) : (
        <div className="table-wrap" aria-busy={list.isFetching || undefined}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Enquiry</th>
                <th scope="col">Stage</th>
                <th scope="col" className="hide-sm">
                  Event date
                </th>
                <th scope="col" className="hide-md">
                  Source
                </th>
                <th scope="col" className="num">
                  Value
                </th>
                <th scope="col" className="hide-sm">
                  Follow-up
                </th>
                <th scope="col" className="hide-md">
                  Owner
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((e) => {
                const days = f.daysFromToday(e.nextFollowUpAt);
                return (
                  <tr key={e.id}>
                    <td>
                      <Link href={`/enquiries/${e.id}`} className="primary-cell">
                        {e.title}
                      </Link>
                      <span className="sub">{e.client.name}</span>
                    </td>
                    <td>
                      <StagePill stage={e.stage} />
                    </td>
                    <td className="hide-sm tnum nowrap">
                      {e.eventDate ? f.calendarDate(e.eventDate) : <span className="muted">—</span>}
                    </td>
                    <td className="hide-md">
                      {ENQUIRY_SOURCE_LABELS[e.source as EnquirySource] ?? e.source}
                    </td>
                    <td className="num">
                      {e.valueMinor !== null ? f.money(e.valueMinor) : <span className="muted">—</span>}
                      {e.valueBasis === 'estimate' ? (
                        <span className="sub">estimate</span>
                      ) : e.latestQuote ? (
                        <span className="sub mono">{e.latestQuote.reference}</span>
                      ) : null}
                    </td>
                    <td className="hide-sm nowrap">
                      {e.nextFollowUpAt ? (
                        <span
                          className="row"
                          style={{ gap: 4, color: days !== null && days < 0 ? 'var(--brick)' : undefined }}
                        >
                          {days !== null && days < 0 ? (
                            <TriangleAlert size={13} aria-label="Overdue" />
                          ) : null}
                          {f.relativeDay(e.nextFollowUpAt)}
                        </span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="hide-md">{e.owner?.name ?? <span className="muted">Unassigned</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {pages > 1 ? (
            <div className="pagination">
              <span>
                Page {list.data.page} of {pages}
              </span>
              <div className="row">
                <Button size="small" disabled={page <= 1} onClick={() => set({ page: String(page - 1) })}>
                  Previous
                </Button>
                <Button size="small" disabled={page >= pages} onClick={() => set({ page: String(page + 1) })}>
                  Next
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      )}
      <NewEnquiryDrawer open={newOpen} onClose={() => setNewOpen(false)} />
    </div>
  );
}

export default function EnquiriesPage() {
  return (
    <Suspense
      fallback={
        <div className="content">
          <SkeletonTable columns={6} />
        </div>
      }
    >
      <EnquiriesView />
    </Suspense>
  );
}
