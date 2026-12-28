'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

const SECTIONS = [
  { href: '/settings', label: 'Studio' },
  { href: '/settings/services', label: 'Services and packages' },
  { href: '/settings/resources', label: 'People, rooms and hours' },
  { href: '/settings/team', label: 'Team' },
  { href: '/settings/templates', label: 'Email templates' },
  { href: '/settings/audit', label: 'Audit log' },
  { href: '/settings/system', label: 'System and demo' },
];

export default function SettingsLayout({ children }: { children: ReactNode }) {
  const path = usePathname();
  return (
    <div className="content">
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings">
          <p className="settings-heading">Settings</p>
          <ul>
            {SECTIONS.map((s) => (
              <li key={s.href}>
                <Link
                  href={s.href}
                  aria-current={
                    (s.href === '/settings' ? path === s.href : path.startsWith(s.href)) ? 'page' : undefined
                  }
                >
                  {s.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="settings-main">{children}</div>
      </div>
    </div>
  );
}
