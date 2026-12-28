'use client';

import type { AvailabilityBlock, Resource, TeamMember } from '@clientflow/shared';
import { useQuery } from '@tanstack/react-query';
import { CalendarOff, Pencil, Plus, Trash2, X } from 'lucide-react';
import { DateTime } from 'luxon';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Modal } from '@/components/ui/dialog';
import { Checkbox, Field, FormError, Input, Select } from '@/components/ui/field';
import { PageHeader, Panel, useTitle } from '@/components/ui/page';
import { ErrorState, ReadOnlyNote, SkeletonPanel } from '@/components/ui/states';
import { api } from '@/lib/api';
import { fromLocalInput } from '@/lib/format';
import { K, useApiMutation } from '@/lib/mutations';
import { useSession } from '@/lib/session';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const KINDS: Record<Resource['kind'], string> = {
  photographer: 'Photographer',
  studio: 'Studio or room',
  equipment: 'Equipment',
};

type Range = { start: string; end: string };
const toTime = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const toMinutes = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return h! * 60 + m!;
};

function hoursSummary(r: Resource) {
  if (!r.availability.length) return 'No working hours set: bookings outside hours are not flagged.';
  const byDay = new Map<number, string[]>();
  for (const a of [...r.availability].sort(
    (x, y) => x.weekday - y.weekday || x.startMinute - y.startMinute,
  )) {
    byDay.set(a.weekday, [
      ...(byDay.get(a.weekday) ?? []),
      `${toTime(a.startMinute)}–${a.endMinute === 1440 ? '24:00' : toTime(a.endMinute)}`,
    ]);
  }
  return [...byDay.entries()].map(([d, rs]) => `${DAYS[d - 1]!.slice(0, 3)} ${rs.join(', ')}`).join(' · ');
}

function ResourceModal({
  resource,
  open,
  onClose,
  members,
}: {
  resource: Resource | null;
  open: boolean;
  onClose: () => void;
  members: TeamMember[];
}) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Resource['kind']>('photographer');
  const [userId, setUserId] = useState('');
  const [active, setActive] = useState(true);
  const [days, setDays] = useState<Range[][]>(() => DAYS.map(() => []));
  useEffect(() => {
    if (!open) return;
    setName(resource?.name ?? '');
    setKind(resource?.kind ?? 'photographer');
    setUserId(resource?.userId ?? '');
    setActive(resource?.active ?? true);
    const next: Range[][] = DAYS.map(() => []);
    for (const a of resource?.availability ?? [])
      next[a.weekday - 1]!.push({
        start: toTime(a.startMinute),
        end: a.endMinute === 1440 ? '24:00' : toTime(a.endMinute),
      });
    for (const d of next) d.sort((x, y) => x.start.localeCompare(y.start));
    setDays(resource ? next : DAYS.map((_, i) => (i < 5 ? [{ start: '09:00', end: '17:00' }] : [])));
  }, [open, resource]);
  const problems = days.flatMap((ranges, i) => {
    const sorted = [...ranges].sort((a, b) => a.start.localeCompare(b.start));
    const out: string[] = [];
    sorted.forEach((r, j) => {
      if (!r.start || !r.end || toMinutes(r.end) <= toMinutes(r.start))
        out.push(`${DAYS[i]}: each end time must be after its start.`);
      else if (j > 0 && toMinutes(r.start) < toMinutes(sorted[j - 1]!.end))
        out.push(`${DAYS[i]}: hours overlap.`);
    });
    return out;
  });
  const setRange = (day: number, idx: number, patch: Partial<Range>) =>
    setDays(days.map((rs, i) => (i === day ? rs.map((r, j) => (j === idx ? { ...r, ...patch } : r)) : rs)));
  const save = useApiMutation(
    () =>
      api(resource ? `/settings/resources/${resource.id}` : '/settings/resources', {
        method: resource ? 'PUT' : 'POST',
        body: {
          name: name.trim(),
          kind,
          userId: kind === 'photographer' && userId ? userId : null,
          active,
          availability: days.flatMap((rs, i) =>
            rs.map((r) => ({
              weekday: i + 1,
              startMinute: toMinutes(r.start),
              endMinute: r.end === '24:00' ? 1440 : toMinutes(r.end),
            })),
          ),
        },
      }),
    {
      invalidate: [K.settings('resources'), K.calendar],
      success: resource ? 'Saved' : 'Added',
      errorTitle: false,
      onSuccess: onClose,
    },
  );
  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={resource ? `Edit ${resource.name}` : 'Add a person or room'}
      subtitle="Bookings are made against one of these. Working hours are used to warn about bookings outside them."
      onSubmit={() => name.trim() && !problems.length && save.mutate()}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            type="submit"
            variant="primary"
            busy={save.isPending}
            disabled={!name.trim() || problems.length > 0}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="stack-l">
        <div className="form-grid">
          <Field label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
          </Field>
          <Field label="Type">
            <Select value={kind} onChange={(e) => setKind(e.target.value as Resource['kind'])}>
              {Object.entries(KINDS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          {kind === 'photographer' ? (
            <Field label="Team member" optional hint="Links this calendar to a person who signs in.">
              <Select value={userId} onChange={(e) => setUserId(e.target.value)}>
                <option value="">Not linked</option>
                {members.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <div className="field" style={{ justifyContent: 'flex-end' }}>
            <Checkbox
              label="Available for new bookings"
              checked={active}
              onChange={(e) => setActive(e.target.checked)}
            />
          </div>
        </div>
        <fieldset className="fieldset">
          <legend>Working hours</legend>
          <div className="stack-s">
            {DAYS.map((d, i) => (
              <div key={d} className="hours-row">
                <span className="small" style={{ fontWeight: 500 }}>
                  {d}
                </span>
                <div className="stack-s">
                  {days[i]!.length === 0 ? <span className="small muted">Not working</span> : null}
                  {days[i]!.map((r, j) => (
                    <div key={j} className="row">
                      <Input
                        type="time"
                        value={r.start}
                        onChange={(e) => setRange(i, j, { start: e.target.value })}
                        aria-label={`${d} start`}
                        style={{ width: 120 }}
                      />
                      <span className="muted">to</span>
                      <Input
                        type="time"
                        value={r.end === '24:00' ? '23:59' : r.end}
                        onChange={(e) => setRange(i, j, { end: e.target.value })}
                        aria-label={`${d} end`}
                        style={{ width: 120 }}
                      />
                      <Button
                        size="small"
                        variant="ghost"
                        icon={<X />}
                        label={`Remove ${d} hours`}
                        onClick={() =>
                          setDays(days.map((rs, k) => (k === i ? rs.filter((_, x) => x !== j) : rs)))
                        }
                      />
                    </div>
                  ))}
                </div>
                <Button
                  size="small"
                  variant="ghost"
                  icon={<Plus />}
                  onClick={() =>
                    setDays(
                      days.map((rs, k) =>
                        k === i
                          ? [
                              ...rs,
                              rs.length ? { start: '18:00', end: '22:00' } : { start: '09:00', end: '17:00' },
                            ]
                          : rs,
                      ),
                    )
                  }
                >
                  Add hours
                </Button>
              </div>
            ))}
          </div>
        </fieldset>
        {problems.length ? (
          <ul className="small" style={{ color: 'var(--brick)', margin: 0, paddingLeft: 18 }}>
            {[...new Set(problems)].map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        ) : null}
        <FormError error={save.error} />
      </div>
    </Modal>
  );
}

function BlockModal({
  open,
  onClose,
  resources,
}: {
  open: boolean;
  onClose: () => void;
  resources: Resource[];
}) {
  const { org } = useSession();
  const [resourceId, setResourceId] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (!open) return;
    const tomorrow = DateTime.now().setZone(org.timezone).plus({ days: 1 }).startOf('day');
    setResourceId(resources[0]?.id ?? '');
    setStart(tomorrow.toFormat("yyyy-MM-dd'T'HH:mm"));
    setEnd(tomorrow.plus({ days: 1 }).toFormat("yyyy-MM-dd'T'HH:mm"));
    setReason('');
  }, [open, resources, org.timezone]);
  const startsAt = fromLocalInput(start, org.timezone);
  const endsAt = fromLocalInput(end, org.timezone);
  const bad = Boolean(startsAt && endsAt && endsAt <= startsAt);
  const add = useApiMutation(
    () =>
      api<AvailabilityBlock>('/settings/availability-blocks', {
        method: 'POST',
        body: { resourceId, startsAt, endsAt, reason: reason.trim() },
      }),
    {
      invalidate: [K.calendar, ['blocks']],
      success: 'Time blocked out',
      errorTitle: false,
      onSuccess: onClose,
    },
  );
  const ok = resourceId && startsAt && endsAt && !bad && reason.trim();
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Block out time"
      subtitle="Holidays, gear servicing or anything else. New bookings that overlap are flagged."
      onSubmit={() => ok && add.mutate()}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={add.isPending} disabled={!ok}>
            Block out
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="Who or what" className="span-2">
          <Select value={resourceId} onChange={(e) => setResourceId(e.target.value)}>
            {resources.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="From" hint={org.timezone.replace(/_/g, ' ')}>
          <Input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
        </Field>
        <Field label="Until" error={bad ? 'Must be after the start.' : null}>
          <Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
        </Field>
        <Field label="Reason" className="span-2">
          <Input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={200}
            placeholder="Annual leave"
          />
        </Field>
        <div className="span-2">
          <FormError error={add.error} />
        </div>
      </div>
    </Modal>
  );
}

export default function ResourcesPage() {
  useTitle('People, rooms and hours');
  const { f, isOwner, canWrite } = useSession();
  const [editing, setEditing] = useState<Resource | null | 'new'>(null);
  const [blockOpen, setBlockOpen] = useState(false);
  const [removing, setRemoving] = useState<AvailabilityBlock | null>(null);
  const resources = useQuery({
    queryKey: K.settings('resources'),
    queryFn: () => api<Resource[]>('/settings/resources'),
  });
  const team = useQuery({
    queryKey: K.settings('team'),
    queryFn: () => api<{ members: TeamMember[] }>('/settings/team'),
    enabled: isOwner,
  });
  const blocks = useQuery({
    queryKey: ['blocks'],
    queryFn: () => api<AvailabilityBlock[]>('/settings/availability-blocks'),
  });
  const remove = useApiMutation(
    (id: string) => api(`/settings/availability-blocks/${id}`, { method: 'DELETE' }),
    {
      invalidate: [K.calendar, ['blocks']],
      success: 'Block removed',
      errorTitle: false,
      onSuccess: () => setRemoving(null),
    },
  );
  const nameOf = (id: string) => resources.data?.find((r) => r.id === id)?.name ?? 'Unknown';

  return (
    <div className="stack-l">
      <PageHeader
        title="People, rooms and hours"
        meta="What can be booked, when it normally works, and time that is blocked out."
        actions={
          isOwner ? (
            <Button variant="primary" icon={<Plus />} onClick={() => setEditing('new')}>
              Add
            </Button>
          ) : (
            <ReadOnlyNote>Only owners change people and hours</ReadOnlyNote>
          )
        }
      />
      {resources.isPending ? (
        <SkeletonPanel lines={4} />
      ) : resources.error ? (
        <ErrorState error={resources.error} onRetry={() => void resources.refetch()} />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <tbody>
              {resources.data.map((r) => (
                <tr key={r.id} style={r.active ? undefined : { opacity: 0.65 }}>
                  <td>
                    <span className="primary-cell">{r.name}</span>
                    <span className="sub">
                      {KINDS[r.kind]}
                      {r.active ? '' : ' · not taking bookings'}
                    </span>
                  </td>
                  <td className="small ink-2">{hoursSummary(r)}</td>
                  <td className="num">
                    {isOwner ? (
                      <Button
                        size="small"
                        variant="ghost"
                        icon={<Pencil />}
                        label={`Edit ${r.name}`}
                        onClick={() => setEditing(r)}
                      />
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Panel
        title="Blocked-out time"
        sub="Current and upcoming"
        flush
        actions={
          canWrite && resources.data?.length ? (
            <Button size="small" icon={<CalendarOff />} onClick={() => setBlockOpen(true)}>
              Block out time
            </Button>
          ) : null
        }
      >
        {blocks.isPending ? (
          <div style={{ padding: 16 }}>
            <SkeletonPanel lines={2} />
          </div>
        ) : blocks.error ? (
          <ErrorState error={blocks.error} onRetry={() => void blocks.refetch()} />
        ) : blocks.data.length ? (
          <ul className="list-rows small">
            {blocks.data.map((b) => (
              <li key={b.id} className="spread">
                <span>
                  <span style={{ fontWeight: 500 }}>{nameOf(b.resourceId)}</span> · {b.reason}
                  <span className="muted" style={{ display: 'block' }}>
                    {f.dateTime(b.startsAt)} to {f.dateTime(b.endsAt)}
                  </span>
                </span>
                {canWrite ? (
                  <Button
                    size="small"
                    variant="ghost"
                    icon={<Trash2 />}
                    label="Remove block"
                    onClick={() => setRemoving(b)}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty-inline">Nothing blocked out.</p>
        )}
      </Panel>
      <ResourceModal
        resource={editing === 'new' ? null : editing}
        open={editing !== null}
        onClose={() => setEditing(null)}
        members={team.data?.members ?? []}
      />
      <BlockModal
        open={blockOpen}
        onClose={() => setBlockOpen(false)}
        resources={(resources.data ?? []).filter((r) => r.active)}
      />
      <ConfirmDialog
        open={Boolean(removing)}
        onClose={() => setRemoving(null)}
        title="Remove this block?"
        body={
          removing
            ? `${nameOf(removing.resourceId)} becomes bookable again from ${f.dateTime(removing.startsAt)}.`
            : ''
        }
        confirmLabel="Remove block"
        danger
        busy={remove.isPending}
        error={remove.error}
        onConfirm={() => {
          if (removing) remove.mutate(removing.id);
        }}
      />
    </div>
  );
}
