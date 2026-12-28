'use client';

import type { TimelineEntry } from '@clientflow/shared';
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useFormat } from '@/lib/session';

/** Notes, audit events and emails for one record, newest first. */
export function Timeline({
  entries,
  empty = 'Nothing has happened yet.',
}: {
  entries: TimelineEntry[];
  empty?: string;
}) {
  const f = useFormat();
  if (!entries.length) return <p className="empty-inline">{empty}</p>;
  return (
    <ol className="timeline">
      {entries.map((e) => {
        const kind =
          e.kind === 'note'
            ? 'note'
            : e.kind === 'email'
              ? 'email'
              : e.actor.startsWith('Client')
                ? 'client'
                : '';
        return (
          <li key={`${e.kind}-${e.id}`}>
            <span className={`dot ${kind}`} aria-hidden />
            <div style={{ minWidth: 0 }}>
              <div className="what">
                {e.kind === 'note' ? <strong style={{ fontWeight: 500 }}>{e.actor}</strong> : null}
                {e.kind === 'note' ? ' added a note' : e.summary}
              </div>
              <div className="when">
                {e.kind !== 'note' ? `${e.actor} · ` : ''}
                <time dateTime={String(e.at)}>{f.dateTime(e.at)}</time>
              </div>
              {e.kind === 'note' && e.body ? <div className="note-body">{e.body}</div> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy-field">
      <input
        className="input"
        readOnly
        value={value}
        aria-label={label}
        onFocus={(e) => e.currentTarget.select()}
      />
      <Button
        icon={copied ? <Check /> : <Copy />}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
          } catch {
            setCopied(false);
          }
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}
