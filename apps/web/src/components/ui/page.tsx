'use client';

import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useEffect, type ReactNode } from 'react';

export function PageHeader({
  title,
  crumbs,
  meta,
  actions,
  status,
}: {
  title: ReactNode;
  crumbs?: { href: string; label: string }[];
  meta?: ReactNode;
  actions?: ReactNode;
  status?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div style={{ minWidth: 0 }}>
        {crumbs?.length ? (
          <nav className="eyebrow" aria-label="Breadcrumb">
            {crumbs.map((c, i) => (
              <span key={c.href} className="row" style={{ gap: 6 }}>
                {i > 0 ? <ChevronRight size={12} aria-hidden /> : null}
                <Link href={c.href}>{c.label}</Link>
              </span>
            ))}
          </nav>
        ) : null}
        <div className="row-wrap" style={{ gap: 10 }}>
          <h1>{title}</h1>
          {status}
        </div>
        {meta ? <div className="meta">{meta}</div> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </header>
  );
}

export function Panel({
  title,
  sub,
  actions,
  children,
  footer,
  flush,
  id,
}: {
  title?: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  flush?: boolean;
  id?: string;
}) {
  return (
    <section className="panel" aria-labelledby={id}>
      {title ? (
        <header className="panel-head">
          <h2 id={id}>
            {title} {sub ? <span className="sub">{sub}</span> : null}
          </h2>
          {actions ? <div className="row">{actions}</div> : null}
        </header>
      ) : null}
      {flush ? children : <div className="panel-body">{children}</div>}
      {footer ? <footer className="panel-foot">{footer}</footer> : null}
    </section>
  );
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; icon?: ReactNode }[];
  label: string;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Sets document.title for client-rendered pages. */
export function useTitle(title: string | undefined) {
  useEffect(() => {
    if (title) document.title = `${title} · ClientFlow`;
  }, [title]);
}
