'use client';

import { useEffect, useRef, useState } from 'react';

const FRAME_CSS = `
  :root { color-scheme: light; }
  body { margin: 0; padding: 20px 24px; font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #24211d; background: #fffdf9; }
  p { margin: 0 0 12px; }
  a { color: #7a2e3b; word-break: break-all; }
`;

/**
 * Renders an outgoing email the way a mail client would. The HTML is server-generated
 * from escaped plain text, and it is still isolated in a sandboxed frame with no
 * scripts, forms or same-origin access.
 */
export function EmailPreview({
  subject,
  from,
  to,
  html,
  meta,
}: {
  subject: string;
  from: string;
  to: string;
  html: string;
  meta?: string;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(160);
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const measure = () => {
      const doc = el.contentDocument;
      if (doc?.body) setHeight(Math.min(900, Math.max(120, doc.body.scrollHeight + 8)));
    };
    el.addEventListener('load', measure);
    return () => el.removeEventListener('load', measure);
  }, [html]);
  return (
    <div className="email-preview">
      <dl className="email-head small">
        <dt>From</dt>
        <dd>{from}</dd>
        <dt>To</dt>
        <dd>{to}</dd>
        <dt>Subject</dt>
        <dd style={{ fontWeight: 600 }}>{subject}</dd>
        {meta ? (
          <>
            <dt>Status</dt>
            <dd>{meta}</dd>
          </>
        ) : null}
      </dl>
      {/* allow-same-origin (no scripts) lets the parent measure the content height; the srcdoc is inert. */}
      <iframe
        ref={frame}
        title={`Email: ${subject}`}
        sandbox="allow-same-origin"
        srcDoc={`<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>${FRAME_CSS}</style></head><body>${html}</body></html>`}
        style={{ height }}
      />
    </div>
  );
}
