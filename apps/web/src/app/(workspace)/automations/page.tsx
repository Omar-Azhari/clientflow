'use client';

import {
  TEMPLATE_LABELS,
  type AutomationRuleView,
  type EmailMessageView,
  type Paginated,
  type ReminderView,
  type TemplateKey,
} from '@clientflow/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { BellOff, Inbox, Pencil, Plus, Workflow } from 'lucide-react';
import Link from 'next/link';
import { Suspense, useEffect, useState } from 'react';
import { EmailPreview } from '@/components/common/email-preview';
import { Pagination } from '@/components/common/pagination';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Drawer, Modal } from '@/components/ui/dialog';
import { Checkbox, Field, FormError, Input, Select } from '@/components/ui/field';
import { PageHeader, useTitle } from '@/components/ui/page';
import { EmptyState, ErrorState, SkeletonPanel, SkeletonTable } from '@/components/ui/states';
import { StatusPill } from '@/components/ui/status';
import { api, qs } from '@/lib/api';
import { K, useApiMutation } from '@/lib/mutations';
import { useSession } from '@/lib/session';
import { useUrlState } from '@/lib/url-state';

const TRIGGERS: Record<AutomationRuleView['trigger'], { label: string; anchor: string }> = {
  quote_sent: { label: 'Quote sent', anchor: 'the quote is sent' },
  invoice_due: { label: 'Invoice due date', anchor: 'the invoice is due' },
  booking_start: { label: 'Booking start', anchor: 'the booking starts' },
};

/** "3 days after the quote is sent", "2 hours before the booking starts". */
function describeOffset(minutes: number, trigger: AutomationRuleView['trigger']): string {
  const anchor = TRIGGERS[trigger].anchor;
  if (minutes === 0) return `When ${anchor}`;
  const abs = Math.abs(minutes);
  const [n, unit] =
    abs % 1440 === 0 ? [abs / 1440, 'day'] : abs % 60 === 0 ? [abs / 60, 'hour'] : [abs, 'minute'];
  return `${n} ${unit}${n === 1 ? '' : 's'} ${minutes < 0 ? 'before' : 'after'} ${anchor}`;
}

function RuleModal({
  rule,
  open,
  onClose,
}: {
  rule: AutomationRuleView | null;
  open: boolean;
  onClose: () => void;
}) {
  const [d, setD] = useState({
    name: '',
    trigger: 'quote_sent' as AutomationRuleView['trigger'],
    amount: '3',
    unit: 'days',
    direction: 'after',
    templateKey: 'quote_follow_up',
    active: true,
  });
  useEffect(() => {
    if (!open) return;
    if (!rule) {
      setD({
        name: '',
        trigger: 'quote_sent',
        amount: '3',
        unit: 'days',
        direction: 'after',
        templateKey: 'quote_follow_up',
        active: true,
      });
      return;
    }
    const abs = Math.abs(rule.offsetMinutes);
    const unit = abs % 1440 === 0 ? 'days' : 'hours';
    setD({
      name: rule.name,
      trigger: rule.trigger,
      amount: String(unit === 'days' ? abs / 1440 : Math.round(abs / 60)),
      unit,
      direction: rule.offsetMinutes < 0 ? 'before' : 'after',
      templateKey: rule.templateKey,
      active: rule.active,
    });
  }, [open, rule]);
  const amount = Number(d.amount);
  const validAmount = Number.isInteger(amount) && amount >= 0 && amount <= (d.unit === 'days' ? 90 : 2160);
  const offsetMinutes = (d.direction === 'before' ? -1 : 1) * amount * (d.unit === 'days' ? 1440 : 60);
  const body = {
    name: d.name.trim(),
    trigger: d.trigger,
    offsetMinutes,
    templateKey: d.templateKey,
    active: d.active,
  };
  const save = useApiMutation(
    () =>
      api(rule ? `/settings/automations/${rule.id}` : '/settings/automations', {
        method: rule ? 'PUT' : 'POST',
        body,
      }),
    {
      invalidate: [K.settings('automations'), K.reminders],
      success: rule ? 'Automation saved' : 'Automation added',
      errorTitle: false,
      onSuccess: onClose,
    },
  );
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={rule ? 'Edit automation' : 'New automation'}
      subtitle="Schedules an email reminder each time the trigger happens. Changes apply to new triggers; reminders already scheduled keep their time."
      onSubmit={() => d.name.trim() && validAmount && save.mutate()}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            type="submit"
            variant="primary"
            busy={save.isPending}
            disabled={!d.name.trim() || !validAmount}
          >
            Save automation
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="Name" className="span-2">
          <Input
            value={d.name}
            onChange={(e) => setD({ ...d, name: e.target.value })}
            maxLength={120}
            placeholder="Nudge on unanswered quotes"
          />
        </Field>
        <Field label="Trigger" className="span-2">
          <Select
            value={d.trigger}
            onChange={(e) => setD({ ...d, trigger: e.target.value as AutomationRuleView['trigger'] })}
          >
            {Object.entries(TRIGGERS).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </Select>
        </Field>
        <div className="span-2 field">
          <span className="label">Timing</span>
          <div className="row">
            <Input
              value={d.amount}
              onChange={(e) => setD({ ...d, amount: e.target.value.replace(/[^\d]/g, '') })}
              inputMode="numeric"
              aria-label="Amount"
              style={{ width: 72 }}
              aria-invalid={!validAmount || undefined}
            />
            <Select
              value={d.unit}
              onChange={(e) => setD({ ...d, unit: e.target.value })}
              aria-label="Unit"
              style={{ width: 104 }}
            >
              <option value="days">days</option>
              <option value="hours">hours</option>
            </Select>
            <Select
              value={d.direction}
              onChange={(e) => setD({ ...d, direction: e.target.value })}
              aria-label="Before or after"
              style={{ width: 104 }}
            >
              <option value="before">before</option>
              <option value="after">after</option>
            </Select>
            <span className="small ink-2">{TRIGGERS[d.trigger].anchor}</span>
          </div>
          {!validAmount ? <p className="error">Use a whole number up to 90 days.</p> : null}
        </div>
        <Field label="Email template" className="span-2" hint="Edit wording in Settings, Templates.">
          <Select value={d.templateKey} onChange={(e) => setD({ ...d, templateKey: e.target.value })}>
            {(Object.entries(TEMPLATE_LABELS) as [TemplateKey, string][])
              .filter(([k]) => k !== 'team_invite')
              .map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
          </Select>
        </Field>
        <div className="span-2">
          <Checkbox
            label="Active"
            hint="Inactive automations schedule nothing new."
            checked={d.active}
            onChange={(e) => setD({ ...d, active: e.target.checked })}
          />
        </div>
        <div className="span-2">
          <FormError error={save.error} />
        </div>
      </div>
    </Modal>
  );
}

function Rules() {
  const { isOwner } = useSession();
  const [editing, setEditing] = useState<AutomationRuleView | null | 'new'>(null);
  const rules = useQuery({
    queryKey: K.settings('automations'),
    queryFn: () => api<AutomationRuleView[]>('/settings/automations'),
  });
  if (rules.isPending) return <SkeletonTable columns={4} rows={3} />;
  if (rules.error) return <ErrorState error={rules.error} onRetry={() => void rules.refetch()} />;
  return (
    <div className="stack">
      <div className="spread">
        <p className="small ink-2" style={{ maxWidth: 640 }}>
          Automations schedule reminder emails from things that happen in ClientFlow. Reminders stop by
          themselves when they no longer apply, for example when an invoice is paid or a quote is accepted.
        </p>
        {isOwner ? (
          <Button icon={<Plus />} onClick={() => setEditing('new')}>
            New automation
          </Button>
        ) : null}
      </div>
      {rules.data.length === 0 ? (
        <div className="panel">
          <EmptyState icon={<Workflow />} title="No automations">
            Add one to follow up on quotes, chase payments or remind clients before a shoot.
          </EmptyState>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Automation</th>
                <th scope="col" className="hide-sm">
                  Sends
                </th>
                <th scope="col" className="num">
                  Scheduled
                </th>
                <th scope="col">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rules.data.map((r) => (
                <tr key={r.id}>
                  <td>
                    <span className="primary-cell">{r.name}</span>
                    <span className="sub">
                      {describeOffset(r.offsetMinutes, r.trigger)}
                      {r.active ? '' : ' · paused'}
                    </span>
                  </td>
                  <td className="hide-sm">
                    {TEMPLATE_LABELS[r.templateKey as TemplateKey] ?? r.templateKey}
                  </td>
                  <td className="num">{r.scheduledCount || <span className="muted">—</span>}</td>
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
      <RuleModal
        rule={editing === 'new' ? null : editing}
        open={editing !== null}
        onClose={() => setEditing(null)}
      />
    </div>
  );
}

function targetHref(r: ReminderView) {
  if (r.targetType === 'invoice') return `/invoices/${r.targetId}`;
  if (r.targetType === 'quote') return `/quotes/${r.targetId}`;
  if (r.targetType === 'booking') return `/calendar?booking=${r.targetId}`;
  if (r.targetType === 'enquiry') return `/enquiries/${r.targetId}`;
  return null;
}

function Reminders() {
  const { f, canWrite } = useSession();
  const { get, set } = useUrlState();
  const status = get('rstatus') || 'scheduled';
  const page = Math.max(1, Number(get('page') || 1));
  const [cancelling, setCancelling] = useState<ReminderView | null>(null);
  const params = { status: status === 'all' ? undefined : status, page, pageSize: 25 };
  const list = useQuery({
    queryKey: ['reminders', params],
    queryFn: () => api<Paginated<ReminderView>>(`/reminders${qs(params)}`),
    placeholderData: keepPreviousData,
  });
  const cancel = useApiMutation((id: string) => api(`/reminders/${id}`, { method: 'DELETE' }), {
    invalidate: [K.reminders, K.settings('automations')],
    success: 'Reminder cancelled',
    errorTitle: false,
    onSuccess: () => setCancelling(null),
  });
  return (
    <div className="stack">
      <div className="toolbar">
        <Select
          value={status}
          onChange={(e) => set({ rstatus: e.target.value === 'scheduled' ? null : e.target.value })}
          aria-label="Reminder status"
          style={{ width: 170 }}
        >
          <option value="scheduled">Scheduled</option>
          <option value="sent">Sent</option>
          <option value="skipped">Skipped</option>
          <option value="cancelled">Cancelled</option>
          <option value="all">All</option>
        </Select>
        <span className="small muted">
          Due times are in {f.zone.replace(/_/g, ' ')}. Due reminders run every minute.
        </span>
      </div>
      {list.isPending ? (
        <SkeletonTable columns={4} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.data.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={<BellOff />}
            title={status === 'scheduled' ? 'Nothing scheduled' : 'No reminders here'}
          >
            Reminders are scheduled when you send a quote, issue an invoice or confirm a booking.
          </EmptyState>
        </div>
      ) : (
        <div className="table-wrap" aria-busy={list.isFetching || undefined}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Due</th>
                <th scope="col">Reminder</th>
                <th scope="col" className="hide-sm">
                  Status
                </th>
                <th scope="col">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((r) => {
                const href = targetHref(r);
                return (
                  <tr key={r.id}>
                    <td className="tnum" style={{ whiteSpace: 'nowrap' }}>
                      {f.shortDate(r.dueAt)}
                      <span className="sub">{f.time(r.dueAt)}</span>
                    </td>
                    <td>
                      {href ? (
                        <Link href={href} className="primary-cell">
                          {r.targetLabel}
                        </Link>
                      ) : (
                        <span className="primary-cell">{r.targetLabel}</span>
                      )}
                      <span className="sub">
                        {r.automationRuleName ?? (r.note || r.kind.replace(/_/g, ' '))}
                        {r.templateKey
                          ? ` · ${TEMPLATE_LABELS[r.templateKey as TemplateKey] ?? r.templateKey}`
                          : ''}
                        {r.skipReason ? ` · ${r.skipReason}` : ''}
                      </span>
                    </td>
                    <td className="hide-sm">
                      <StatusPill status={r.status} />
                    </td>
                    <td className="num">
                      {canWrite && r.status === 'scheduled' ? (
                        <Button size="small" variant="ghost" onClick={() => setCancelling(r)}>
                          Cancel
                        </Button>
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
      <ConfirmDialog
        open={Boolean(cancelling)}
        onClose={() => setCancelling(null)}
        title="Cancel this reminder?"
        body={
          cancelling
            ? `“${cancelling.targetLabel}” will not be emailed on ${f.dateTime(cancelling.dueAt)}. Other reminders are not affected.`
            : ''
        }
        confirmLabel="Cancel reminder"
        danger
        busy={cancel.isPending}
        error={cancel.error}
        onConfirm={() => {
          if (cancelling) cancel.mutate(cancelling.id);
        }}
      />
    </div>
  );
}

const MESSAGE_STATUS: Record<EmailMessageView['status'], string> = {
  queued: 'Queued for delivery',
  previewed: 'Recorded in preview mode',
  sent: 'Delivered to the email provider',
  failed: 'Delivery failed',
};

function OutboxMessage({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { org, f } = useSession();
  const msg = useQuery({
    queryKey: ['outbox', id],
    queryFn: () => api<EmailMessageView>(`/outbox/${id}`),
    enabled: Boolean(id),
  });
  const m = msg.data;
  return (
    <Drawer
      open={Boolean(id)}
      onClose={onClose}
      title="Email preview"
      subtitle={m ? f.dateTime(m.createdAt) : undefined}
      wide
    >
      {msg.isPending ? (
        <SkeletonPanel lines={6} />
      ) : msg.error || !m ? (
        <ErrorState error={msg.error} onRetry={() => void msg.refetch()} />
      ) : (
        <div className="stack">
          {m.provider === 'preview' || m.status === 'previewed' ? (
            <div className="notice">
              Preview mode: this message was recorded here and not delivered to anyone.
            </div>
          ) : null}
          {m.lastError ? <div className="notice danger">Last attempt failed: {m.lastError}</div> : null}
          <EmailPreview
            subject={m.subject}
            from={`${org.portalDisplayName || org.name} via ClientFlow`}
            to={m.toName ? `${m.toName} <${m.toEmail}>` : m.toEmail}
            html={m.bodyHtml}
            meta={`${MESSAGE_STATUS[m.status]}${m.attempts > 1 ? ` after ${m.attempts} attempts` : ''}${m.sentAt ? `, ${f.dateTime(m.sentAt)}` : ''}`}
          />
        </div>
      )}
    </Drawer>
  );
}

function Outbox() {
  const { f } = useSession();
  const { get, set } = useUrlState();
  const status = get('ostatus');
  const page = Math.max(1, Number(get('page') || 1));
  const open = get('message') || null;
  const params = { status: status || undefined, page, pageSize: 25 };
  const list = useQuery({
    queryKey: ['outbox', params],
    queryFn: () => api<Paginated<EmailMessageView>>(`/outbox${qs(params)}`),
    placeholderData: keepPreviousData,
    refetchInterval: 10_000,
  });
  return (
    <div className="stack">
      <div className="toolbar">
        <Select
          value={status}
          onChange={(e) => set({ ostatus: e.target.value || null })}
          aria-label="Delivery status"
          style={{ width: 170 }}
        >
          <option value="">Every status</option>
          <option value="queued">Queued</option>
          <option value="previewed">Previewed</option>
          <option value="sent">Sent</option>
          <option value="failed">Failed</option>
        </Select>
        <span className="small muted">
          Every email ClientFlow generates is listed here. In preview mode nothing leaves this workspace.
        </span>
      </div>
      {list.isPending ? (
        <SkeletonTable columns={4} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.data.length === 0 ? (
        <div className="panel">
          <EmptyState icon={<Inbox />} title="No emails yet">
            Sending a quote or issuing an invoice puts an email here.
          </EmptyState>
        </div>
      ) : (
        <div className="table-wrap" aria-busy={list.isFetching || undefined}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Subject</th>
                <th scope="col" className="hide-sm">
                  To
                </th>
                <th scope="col">Status</th>
                <th scope="col" className="num hide-sm">
                  Created
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((m) => (
                <tr key={m.id}>
                  <td>
                    <button
                      type="button"
                      className="link-button primary-cell"
                      onClick={() => set({ message: m.id })}
                    >
                      {m.subject}
                    </button>
                    <span className="sub">
                      {m.templateKey
                        ? (TEMPLATE_LABELS[m.templateKey as TemplateKey] ?? m.templateKey)
                        : 'Custom message'}
                    </span>
                  </td>
                  <td className="hide-sm">{m.toEmail}</td>
                  <td>
                    <StatusPill status={m.status} />
                  </td>
                  <td className="num hide-sm tnum" style={{ whiteSpace: 'nowrap' }}>
                    {f.shortDate(m.createdAt)}
                    <span className="sub">{f.time(m.createdAt)}</span>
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
      <OutboxMessage id={open} onClose={() => set({ message: null })} />
    </div>
  );
}

const TABS = [
  { value: 'rules', label: 'Automations' },
  { value: 'reminders', label: 'Reminders' },
  { value: 'outbox', label: 'Email outbox' },
] as const;

function AutomationsView() {
  useTitle('Automations');
  const { get, set } = useUrlState();
  const tab = (TABS.find((t) => t.value === get('tab'))?.value ?? 'rules') as (typeof TABS)[number]['value'];
  return (
    <div className="content">
      <PageHeader title="Automations" meta="Reminders, follow-ups and every email sent from your workspace" />
      <div className="tabs" role="tablist" aria-label="Automations sections" style={{ marginBottom: 16 }}>
        {TABS.map((t) => (
          <button
            key={t.value}
            role="tab"
            aria-selected={tab === t.value}
            onClick={() =>
              set({ tab: t.value === 'rules' ? null : t.value, rstatus: null, ostatus: null, message: null })
            }
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'rules' ? <Rules /> : tab === 'reminders' ? <Reminders /> : <Outbox />}
    </div>
  );
}

export default function AutomationsPage() {
  return (
    <Suspense
      fallback={
        <div className="content">
          <SkeletonTable columns={4} />
        </div>
      }
    >
      <AutomationsView />
    </Suspense>
  );
}
