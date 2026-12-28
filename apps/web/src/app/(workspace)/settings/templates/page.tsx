'use client';

import { TEMPLATE_VARIABLES, type EmailTemplateView } from '@clientflow/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { EmailPreview } from '@/components/common/email-preview';
import { Button } from '@/components/ui/button';
import { Field, FormError, Input, Select, Textarea } from '@/components/ui/field';
import { PageHeader, Panel, useTitle } from '@/components/ui/page';
import { ErrorState, ReadOnlyNote, SkeletonPanel } from '@/components/ui/states';
import { api } from '@/lib/api';
import { K, useApiMutation } from '@/lib/mutations';
import { useSession } from '@/lib/session';
import { useUrlState } from '@/lib/url-state';

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function Editor({ template }: { template: EmailTemplateView }) {
  const { org, isOwner, f } = useSession();
  const [subject, setSubject] = useState(template.subject);
  const [body, setBody] = useState(template.body);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const dirty = subject !== template.subject || body !== template.body;
  const debounced = useDebounced({ subject, body }, 300);
  const preview = useQuery({
    queryKey: ['template-preview', debounced],
    queryFn: () =>
      api<{ subject: string; bodyText: string; bodyHtml: string }>('/settings/templates/preview', {
        method: 'POST',
        body: debounced,
      }),
    enabled: Boolean(debounced.subject.trim() && debounced.body.trim()),
    placeholderData: (prev) => prev,
  });
  const save = useApiMutation(
    () =>
      api(`/settings/templates/${template.key}`, { method: 'PUT', body: { subject: subject.trim(), body } }),
    {
      invalidate: [K.settings('templates')],
      success: 'Template saved',
      errorTitle: false,
    },
  );
  const unknown = [...`${subject}\n${body}`.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)]
    .map((m) => m[1]!)
    .filter((n) => !(TEMPLATE_VARIABLES as readonly string[]).includes(n));
  const insert = (name: string) => {
    const el = bodyRef.current;
    const token = `{{${name}}}`;
    if (!el) return setBody(body + token);
    const { selectionStart: s, selectionEnd: e } = el;
    const next = body.slice(0, s) + token + body.slice(e);
    setBody(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(s + token.length, s + token.length);
    });
  };
  return (
    <div className="columns even">
      <Panel title={template.label} sub={`Last changed ${f.shortDate(template.updatedAt)}`}>
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (dirty && subject.trim() && body.trim()) save.mutate();
          }}
        >
          <fieldset
            disabled={!isOwner}
            className="stack"
            style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
          >
            <Field label="Subject">
              <Input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} />
            </Field>
            <Field
              label="Message"
              hint="Plain text. Blank lines start a new paragraph and links become clickable."
            >
              <Textarea
                ref={bodyRef}
                rows={12}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                maxLength={8000}
                style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}
              />
            </Field>
            <div>
              <span className="small" style={{ fontWeight: 500 }}>
                Insert a field
              </span>
              <div className="row-wrap" style={{ gap: 6, marginTop: 6 }}>
                {TEMPLATE_VARIABLES.map((v) => (
                  <button key={v} type="button" className="token" onClick={() => insert(v)}>
                    {v}
                  </button>
                ))}
              </div>
            </div>
          </fieldset>
          {unknown.length ? (
            <div className="notice danger">
              Unknown field{unknown.length === 1 ? '' : 's'}: {[...new Set(unknown)].join(', ')}. These are
              sent exactly as typed.
            </div>
          ) : null}
          <FormError error={save.error} />
          {isOwner ? (
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <Button
                disabled={!dirty}
                onClick={() => {
                  setSubject(template.subject);
                  setBody(template.body);
                }}
              >
                Discard
              </Button>
              <Button
                type="submit"
                variant="primary"
                busy={save.isPending}
                disabled={!dirty || !subject.trim() || !body.trim()}
              >
                Save template
              </Button>
            </div>
          ) : null}
        </form>
      </Panel>
      <div className="stack-s">
        <span className="preview-label">Preview with sample details</span>
        {preview.error ? (
          <ErrorState error={preview.error} onRetry={() => void preview.refetch()} />
        ) : preview.data ? (
          <EmailPreview
            subject={preview.data.subject}
            from={`${org.portalDisplayName || org.name} via ClientFlow`}
            to="Sample Client <client@example.com>"
            html={preview.data.bodyHtml}
          />
        ) : (
          <SkeletonPanel lines={6} />
        )}
      </div>
    </div>
  );
}

export default function TemplatesPage() {
  useTitle('Email templates');
  const { isOwner } = useSession();
  const { get, set } = useUrlState();
  const list = useQuery({
    queryKey: K.settings('templates'),
    queryFn: () => api<EmailTemplateView[]>('/settings/templates'),
  });
  const selected = list.data?.find((t) => t.key === get('t')) ?? list.data?.[0];
  return (
    <div className="stack-l">
      <PageHeader
        title="Email templates"
        meta="The wording of every email ClientFlow sends for you."
        actions={isOwner ? null : <ReadOnlyNote>Only owners can edit templates</ReadOnlyNote>}
      />
      {list.isPending ? (
        <SkeletonPanel lines={6} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : (
        <>
          <div className="toolbar">
            <Field label="Template">
              <Select
                value={selected?.key ?? ''}
                onChange={(e) => set({ t: e.target.value })}
                style={{ width: 280 }}
              >
                {list.data.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {selected ? (
            <Editor key={`${selected.key}:${String(selected.updatedAt)}`} template={selected} />
          ) : null}
        </>
      )}
    </div>
  );
}
