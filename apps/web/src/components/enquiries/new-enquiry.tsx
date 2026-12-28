'use client';

import {
  ENQUIRY_SOURCES,
  ENQUIRY_SOURCE_LABELS,
  EVENT_TYPES,
  EVENT_TYPE_LABELS,
  type ClientSummary,
  type EnquiryDetail,
  type Paginated,
  type ParsedEmailSuggestion,
} from '@clientflow/shared';
import { useQuery } from '@tanstack/react-query';
import { ClipboardPaste, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Drawer } from '@/components/ui/dialog';
import { Field, FormError, Input, MoneyInput, Select, Textarea } from '@/components/ui/field';
import { api, qs, type ApiError } from '@/lib/api';
import { K, useApiMutation } from '@/lib/mutations';
import { useSession } from '@/lib/session';

interface Draft {
  clientId: string | null;
  clientLabel: string;
  name: string;
  email: string;
  phone: string;
  title: string;
  eventType: string;
  eventDate: string;
  venue: string;
  guestCount: string;
  source: string;
  estimatedValueMinor: number | null;
  message: string;
}

const EMPTY: Draft = {
  clientId: null,
  clientLabel: '',
  name: '',
  email: '',
  phone: '',
  title: '',
  eventType: 'wedding',
  eventDate: '',
  venue: '',
  guestCount: '',
  source: 'website',
  estimatedValueMinor: null,
  message: '',
};

function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Search existing clients; picking one links the enquiry to them. */
function ClientPicker({ draft, setDraft }: { draft: Draft; setDraft: (d: Partial<Draft>) => void }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const listId = useId();
  const debounced = useDebounced(q);
  const results = useQuery({
    queryKey: ['clients', 'picker', debounced],
    queryFn: () => api<Paginated<ClientSummary>>(`/clients${qs({ q: debounced, pageSize: 6 })}`),
    enabled: debounced.trim().length >= 2,
  });
  if (draft.clientId) {
    return (
      <div className="field">
        <span className="label">Client</span>
        <div
          className="row"
          style={{
            justifyContent: 'space-between',
            padding: '6px 10px',
            border: '1px solid var(--rule)',
            borderRadius: 6,
            background: 'var(--surface-sunken)',
          }}
        >
          <span>
            <strong style={{ fontWeight: 500 }}>{draft.clientLabel}</strong>{' '}
            <span className="muted small">existing client</span>
          </span>
          <Button
            size="small"
            variant="ghost"
            icon={<X />}
            label="Use a different client"
            onClick={() => setDraft({ clientId: null, clientLabel: '' })}
          />
        </div>
      </div>
    );
  }
  return (
    <div className="field" style={{ position: 'relative' }}>
      <label htmlFor={`${listId}-q`}>Existing client</label>
      <Input
        id={`${listId}-q`}
        role="combobox"
        aria-expanded={open && Boolean(results.data?.data.length)}
        aria-controls={listId}
        aria-autocomplete="list"
        placeholder="Search by name or email, or fill in a new client below"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onBlur={() => window.setTimeout(() => setOpen(false), 150)}
      />
      {open && results.data?.data.length ? (
        <ul id={listId} role="listbox" className="menu down" style={{ left: 0, right: 0 }}>
          {results.data.data.map((c) => (
            <li key={c.id} role="option" aria-selected={false}>
              <button
                type="button"
                className="menu-item"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setDraft({ clientId: c.id, clientLabel: c.name });
                  setQ('');
                  setOpen(false);
                }}
              >
                <span className="grow">
                  {c.name} <span className="muted small">{c.email}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function NewEnquiryDrawer({
  open,
  onClose,
  presetClient,
}: {
  open: boolean;
  onClose: () => void;
  presetClient?: { id: string; name: string };
}) {
  const { org } = useSession();
  const router = useRouter();
  const [draft, setDraftState] = useState<Draft>(EMPTY);
  const [pasted, setPasted] = useState('');
  const [showPaste, setShowPaste] = useState(false);
  const [touched, setTouched] = useState(false);
  const setDraft = (d: Partial<Draft>) => setDraftState((s) => ({ ...s, ...d }));

  useEffect(() => {
    if (open) {
      setDraftState(
        presetClient ? { ...EMPTY, clientId: presetClient.id, clientLabel: presetClient.name } : EMPTY,
      );
      setPasted('');
      setShowPaste(false);
      setTouched(false);
    }
  }, [open, presetClient]);

  const parse = useApiMutation(
    (text: string) =>
      api<ParsedEmailSuggestion>('/enquiries/parse-email', { method: 'POST', body: { text } }),
    {
      errorTitle: 'Could not read that email',
      onSuccess: (s) => {
        setDraftState((d) => ({
          ...d,
          clientId: s.existingClient?.id ?? d.clientId,
          clientLabel: s.existingClient?.name ?? d.clientLabel,
          name: s.name ?? d.name,
          email: s.email ?? d.email,
          phone: s.phone ?? d.phone,
          eventDate: s.eventDate ?? d.eventDate,
          eventType: s.eventType ?? d.eventType,
          venue: s.venue ?? d.venue,
          message: s.message || d.message,
          source: 'email',
          title:
            d.title ||
            (s.name
              ? `${s.name} ${(EVENT_TYPE_LABELS[(s.eventType ?? 'other') as keyof typeof EVENT_TYPE_LABELS] ?? 'Enquiry').toLowerCase()}`
              : d.title),
        }));
        setShowPaste(false);
      },
    },
  );

  const create = useApiMutation(
    () =>
      api<EnquiryDetail>('/enquiries', {
        method: 'POST',
        body: {
          ...(draft.clientId
            ? { clientId: draft.clientId }
            : {
                client: {
                  name: draft.name.trim(),
                  email: draft.email.trim() || null,
                  phone: draft.phone.trim() || null,
                },
              }),
          title: draft.title.trim(),
          eventType: draft.eventType,
          eventDate: draft.eventDate || null,
          venue: draft.venue.trim() || null,
          guestCount: draft.guestCount ? Number(draft.guestCount) : null,
          source: draft.source,
          estimatedValueMinor: draft.estimatedValueMinor,
          message: draft.message.trim() || null,
        },
      }),
    {
      errorTitle: false,
      invalidate: [K.enquiries, K.today, K.clients],
      success: 'Enquiry added',
      onSuccess: (e) => {
        onClose();
        router.push(`/enquiries/${e.id}`);
      },
    },
  );

  const problems: Record<string, string> = {};
  if (!draft.clientId && !draft.name.trim())
    problems.name = 'Enter the client’s name, or pick an existing client.';
  if (!draft.clientId && draft.email && !/^\S+@\S+\.\S+$/.test(draft.email.trim()))
    problems.email = 'That email address does not look right.';
  if (!draft.title.trim()) problems.title = 'Give the enquiry a short title, e.g. “Sam & Alex wedding”.';
  if (draft.guestCount && !/^\d{1,6}$/.test(draft.guestCount)) problems.guestCount = 'Enter a whole number.';
  const apiErrors = (create.error as ApiError | null)?.fieldErrors ?? {};
  const err = (k: string) =>
    (touched ? problems[k] : undefined) ?? apiErrors[k] ?? apiErrors[`client.${k}`] ?? null;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      wide
      title="New enquiry"
      subtitle="Log an enquiry from any channel. It starts in New."
      onSubmit={() => {
        setTouched(true);
        if (Object.keys(problems).length === 0) create.mutate();
      }}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={create.isPending}>
            Add enquiry
          </Button>
        </>
      }
    >
      <div className="stack-l">
        {showPaste ? (
          <div className="stack-s">
            <Field
              label="Paste the enquiry email"
              hint="We pick out the name, email, phone, date and venue for you to check. Nothing is sent anywhere else."
            >
              <Textarea rows={6} value={pasted} onChange={(e) => setPasted(e.target.value)} autoFocus />
            </Field>
            <div className="row">
              <Button
                size="small"
                variant="primary"
                busy={parse.isPending}
                disabled={pasted.trim().length < 10}
                onClick={() => parse.mutate(pasted)}
              >
                Fill in from email
              </Button>
              <Button size="small" variant="ghost" onClick={() => setShowPaste(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <Button size="small" icon={<ClipboardPaste />} onClick={() => setShowPaste(true)}>
            Paste an email to fill this in
          </Button>
        )}

        <fieldset className="fieldset stack">
          <legend>Client</legend>
          <ClientPicker draft={draft} setDraft={setDraft} />
          {!draft.clientId ? (
            <div className="form-grid">
              <Field label="Name" className="span-2" error={err('name')}>
                <Input
                  value={draft.name}
                  onChange={(e) => setDraft({ name: e.target.value })}
                  autoComplete="off"
                />
              </Field>
              <Field
                label="Email"
                optional
                hint="An existing client with this email is reused."
                error={err('email')}
              >
                <Input
                  type="email"
                  value={draft.email}
                  onChange={(e) => setDraft({ email: e.target.value })}
                  autoComplete="off"
                />
              </Field>
              <Field label="Phone" optional>
                <Input
                  type="tel"
                  value={draft.phone}
                  onChange={(e) => setDraft({ phone: e.target.value })}
                  autoComplete="off"
                />
              </Field>
            </div>
          ) : null}
        </fieldset>

        <fieldset className="fieldset">
          <legend>Event</legend>
          <div className="form-grid">
            <Field label="Title" className="span-2" error={err('title')}>
              <Input
                value={draft.title}
                onChange={(e) => setDraft({ title: e.target.value })}
                placeholder="Sam & Alex wedding"
              />
            </Field>
            <Field label="Type">
              <Select value={draft.eventType} onChange={(e) => setDraft({ eventType: e.target.value })}>
                {EVENT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {EVENT_TYPE_LABELS[t]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Event date" optional hint="A calendar date; no timezone applies.">
              <Input
                type="date"
                value={draft.eventDate}
                onChange={(e) => setDraft({ eventDate: e.target.value })}
              />
            </Field>
            <Field label="Venue" optional>
              <Input value={draft.venue} onChange={(e) => setDraft({ venue: e.target.value })} />
            </Field>
            <Field label="Guests" optional error={err('guestCount')}>
              <Input
                inputMode="numeric"
                value={draft.guestCount}
                onChange={(e) => setDraft({ guestCount: e.target.value })}
              />
            </Field>
            <Field label="Source">
              <Select value={draft.source} onChange={(e) => setDraft({ source: e.target.value })}>
                {ENQUIRY_SOURCES.map((s) => (
                  <option key={s} value={s}>
                    {ENQUIRY_SOURCE_LABELS[s]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label={`Estimated value (${org.currency})`}
              optional
              hint="Used in the pipeline until a quote exists."
            >
              <MoneyInput
                value={draft.estimatedValueMinor}
                onChange={(v) => setDraft({ estimatedValueMinor: v })}
                currency={org.currency}
              />
            </Field>
            <Field label="Their message" optional className="span-2">
              <Textarea
                rows={4}
                value={draft.message}
                onChange={(e) => setDraft({ message: e.target.value })}
              />
            </Field>
          </div>
        </fieldset>
        <FormError error={create.error && !Object.keys(apiErrors).length ? create.error : null} />
      </div>
    </Drawer>
  );
}
