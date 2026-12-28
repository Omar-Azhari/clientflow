'use client';

import {
  ENQUIRY_STAGES,
  ENQUIRY_STAGE_LABELS,
  MANUAL_ENQUIRY_TRANSITIONS,
  SYSTEM_ONLY_STAGE_REASON,
  canMoveEnquiry,
  type EnquiryListItem,
  type EnquiryStage,
  type Paginated,
} from '@clientflow/shared';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { Clock } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { ConfirmDialog } from '@/components/ui/dialog';
import { useToast } from '@/components/ui/toast';
import { api, isApiError } from '@/lib/api';
import { K } from '@/lib/mutations';
import { useSession } from '@/lib/session';

type Item = EnquiryListItem;

function moveReason(from: EnquiryStage, to: EnquiryStage): string {
  if (SYSTEM_ONLY_STAGE_REASON[to]) return SYSTEM_ONLY_STAGE_REASON[to]!;
  if (from === 'booked')
    return 'A booked enquiry changes stage through its booking: cancel the booking, or mark the project complete.';
  if (from === 'completed') return 'Completed projects are closed.';
  return `An enquiry cannot move from ${ENQUIRY_STAGE_LABELS[from]} to ${ENQUIRY_STAGE_LABELS[to]}.`;
}

function Card({
  item,
  onMove,
  dragging,
  overlay,
}: {
  item: Item;
  onMove?: (to: EnquiryStage) => void;
  dragging?: boolean;
  overlay?: boolean;
}) {
  const { f, canWrite } = useSession();
  const { attributes, listeners, setNodeRef } = useDraggable({
    id: item.id,
    data: { item },
    disabled: !canWrite || overlay,
  });
  const days = f.daysFromToday(item.nextFollowUpAt);
  const overdue = days !== null && days < 0;
  const options = MANUAL_ENQUIRY_TRANSITIONS[item.stage];
  return (
    <article
      ref={overlay ? undefined : setNodeRef}
      className={`card${overlay ? ' overlay' : ''}`}
      data-dragging={dragging || undefined}
      {...(overlay ? {} : attributes)}
      {...(overlay ? {} : listeners)}
      aria-roledescription={
        canWrite ? 'Draggable enquiry. Press space to pick up, arrow keys to move, space to drop.' : undefined
      }
      aria-label={`${item.title}, ${ENQUIRY_STAGE_LABELS[item.stage]}`}
    >
      <Link
        href={`/enquiries/${item.id}`}
        className="card-title"
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        {item.title}
      </Link>
      <div className="card-meta">
        <span>{item.client.name}</span>
        {item.eventDate ? <span>{f.calendarDate(item.eventDate).replace(/^\w+ /, '')}</span> : null}
      </div>
      <div className="card-foot">
        <span
          className="tnum"
          title={
            item.valueBasis === 'estimate'
              ? 'Estimate'
              : item.valueBasis === 'quote'
                ? 'Latest quote'
                : undefined
          }
        >
          {item.valueMinor !== null ? (
            `${item.valueBasis === 'estimate' ? '~' : ''}${f.money(item.valueMinor)}`
          ) : (
            <span className="muted">No value yet</span>
          )}
        </span>
        {item.nextFollowUpAt ? (
          <span className={`follow${overdue ? ' overdue' : ''}`}>
            <Clock aria-hidden />
            {overdue ? 'Overdue' : f.relativeDay(item.nextFollowUpAt)}
          </span>
        ) : null}
      </div>
      {canWrite && options.length && !overlay ? (
        <div
          style={{ marginTop: 8 }}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <label className="visually-hidden" htmlFor={`move-${item.id}`}>
            Move {item.title} to
          </label>
          <select
            id={`move-${item.id}`}
            className="select card-move"
            value=""
            onChange={(e) => {
              if (e.target.value) onMove?.(e.target.value as EnquiryStage);
            }}
          >
            <option value="">Move to…</option>
            {options.map((s) => (
              <option key={s} value={s}>
                {ENQUIRY_STAGE_LABELS[s]}
              </option>
            ))}
          </select>
        </div>
      ) : null}
    </article>
  );
}

function Column({
  stage,
  items,
  activeFrom,
  onMove,
  activeId,
}: {
  stage: EnquiryStage;
  items: Item[];
  activeFrom: EnquiryStage | null;
  onMove: (item: Item, to: EnquiryStage) => void;
  activeId: string | null;
}) {
  const { f } = useSession();
  const { setNodeRef, isOver } = useDroppable({ id: stage });
  const allowed = activeFrom === null || activeFrom === stage || canMoveEnquiry(activeFrom, stage);
  const total = items.reduce((s, i) => s + (i.valueMinor ?? 0), 0);
  return (
    <section
      ref={setNodeRef}
      className="board-col"
      data-over={(isOver && allowed && activeFrom !== stage) || undefined}
      data-disabled={!allowed || undefined}
      aria-label={`${ENQUIRY_STAGE_LABELS[stage]}, ${items.length} enquiries`}
    >
      <header className="board-col-head">
        <h2>{ENQUIRY_STAGE_LABELS[stage]}</h2>
        <span className="meta">
          {items.length} · {f.money(total)}
        </span>
      </header>
      <div className="board-cards">
        {items.map((item) => (
          <Card key={item.id} item={item} dragging={activeId === item.id} onMove={(to) => onMove(item, to)} />
        ))}
        {items.length === 0 ? (
          <p className="muted xsmall" style={{ padding: '4px 6px' }}>
            {stage === 'completed' || stage === 'lost'
              ? 'Closed in the last 90 days appear here.'
              : 'Nothing here.'}
          </p>
        ) : null}
      </div>
    </section>
  );
}

export function EnquiryBoard({ items, queryKey }: { items: Item[]; queryKey: QueryKey }) {
  const client = useQueryClient();
  const toast = useToast();
  const [active, setActive] = useState<Item | null>(null);
  const [lostFor, setLostFor] = useState<Item | null>(null);
  const [busy, setBusy] = useState(false);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } }),
    useSensor(KeyboardSensor),
  );
  const byStage = useMemo(() => {
    const map = new Map<EnquiryStage, Item[]>(ENQUIRY_STAGES.map((s) => [s, []]));
    for (const i of items) map.get(i.stage)?.push(i);
    return map;
  }, [items]);

  const move = async (item: Item, to: EnquiryStage, reason?: string) => {
    if (item.stage === to) return;
    if (!canMoveEnquiry(item.stage, to)) {
      toast.error('Not moved', moveReason(item.stage, to));
      return;
    }
    if (to === 'lost' && reason === undefined) {
      setLostFor(item);
      return;
    }
    const previous = client.getQueryData<Paginated<Item>>(queryKey);
    client.setQueryData<Paginated<Item>>(queryKey, (old) =>
      old ? { ...old, data: old.data.map((x) => (x.id === item.id ? { ...x, stage: to } : x)) } : old,
    );
    try {
      await api(`/enquiries/${item.id}/stage`, {
        method: 'POST',
        body: { toStage: to, expectedStage: item.stage, reason: reason || undefined },
      });
      toast.success(`Moved to ${ENQUIRY_STAGE_LABELS[to]}`, item.title);
      void client.invalidateQueries({ queryKey: K.enquiries });
      void client.invalidateQueries({ queryKey: K.enquiry(item.id) });
      void client.invalidateQueries({ queryKey: K.today });
    } catch (err) {
      client.setQueryData(queryKey, previous);
      toast.error('Not moved', isApiError(err) ? err.message : 'Something went wrong.');
      if (isApiError(err) && err.status === 409) void client.invalidateQueries({ queryKey: K.enquiries });
    }
  };

  const onDragStart = (e: DragStartEvent) => setActive((e.active.data.current as { item: Item }).item);
  const onDragEnd = (e: DragEndEvent) => {
    const item = (e.active.data.current as { item: Item } | undefined)?.item;
    setActive(null);
    const to = e.over?.id as EnquiryStage | undefined;
    if (item && to) void move(item, to);
  };

  const announcements: Announcements = {
    onDragStart: ({ active: a }) => `Picked up ${(a.data.current as { item: Item }).item.title}.`,
    onDragOver: ({ active: a, over }) =>
      over
        ? `${(a.data.current as { item: Item }).item.title} is over ${ENQUIRY_STAGE_LABELS[over.id as EnquiryStage]}.`
        : undefined,
    onDragEnd: ({ active: a, over }) =>
      over
        ? `Dropped ${(a.data.current as { item: Item }).item.title} on ${ENQUIRY_STAGE_LABELS[over.id as EnquiryStage]}.`
        : 'Dropped outside any column; nothing changed.',
    onDragCancel: () => 'Move cancelled; nothing changed.',
  };

  return (
    <>
      <p className="muted small" style={{ marginBottom: 12 }}>
        Drag a card to change its stage, or use <em>Move to…</em> on the card. Booked and Completed are set by
        converting a quote and completing the project.
      </p>
      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragCancel={() => setActive(null)}
        accessibility={{ announcements }}
      >
        <div className="board">
          {ENQUIRY_STAGES.map((stage) => (
            <Column
              key={stage}
              stage={stage}
              items={byStage.get(stage) ?? []}
              activeFrom={active?.stage ?? null}
              activeId={active?.id ?? null}
              onMove={(item, to) => void move(item, to)}
            />
          ))}
        </div>
        <DragOverlay dropAnimation={null}>{active ? <Card item={active} overlay /> : null}</DragOverlay>
      </DndContext>
      <ConfirmDialog
        open={Boolean(lostFor)}
        onClose={() => setLostFor(null)}
        title="Mark as lost"
        body={
          <>
            Move <strong>{lostFor?.title}</strong> to Lost. Open follow-ups are cleared. You can reopen it
            later.
          </>
        }
        confirmLabel="Mark as lost"
        danger
        busy={busy}
        reason={{ label: 'Reason', placeholder: 'Went with another photographer, date unavailable…' }}
        onConfirm={async (reason) => {
          if (!lostFor) return;
          setBusy(true);
          await move(lostFor, 'lost', reason);
          setBusy(false);
          setLostFor(null);
        }}
      />
    </>
  );
}
