'use client';

import { ROLE_LABELS } from '@clientflow/shared';
import { useQueryClient } from '@tanstack/react-query';
import {
  CalendarDays,
  ChartColumn,
  Check,
  CircleDollarSign,
  Clock,
  FileText,
  Inbox,
  LogOut,
  Menu as MenuIcon,
  Receipt,
  Settings,
  Sun,
  Users,
  WifiOff,
  Workflow,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Menu, MenuItem, MenuSeparator } from '@/components/ui/menu';
import { useToast } from '@/components/ui/toast';
import { api, setCsrfToken } from '@/lib/api';
import { initials } from '@/lib/format';
import { useSession } from '@/lib/session';
import { Wordmark } from './wordmark';

const NAV: { href: string; label: string; icon: ReactNode }[][] = [
  [
    { href: '/today', label: 'Today', icon: <Sun /> },
    { href: '/enquiries', label: 'Enquiries', icon: <Inbox /> },
    { href: '/calendar', label: 'Calendar', icon: <CalendarDays /> },
    { href: '/clients', label: 'Clients', icon: <Users /> },
    { href: '/quotes', label: 'Quotes', icon: <FileText /> },
    { href: '/invoices', label: 'Invoices', icon: <Receipt /> },
  ],
  [
    { href: '/automations', label: 'Automations', icon: <Workflow /> },
    { href: '/reports', label: 'Reports', icon: <ChartColumn /> },
    { href: '/settings', label: 'Settings', icon: <Settings /> },
  ],
];

function subscribeOnline(cb: () => void) {
  window.addEventListener('online', cb);
  window.addEventListener('offline', cb);
  return () => {
    window.removeEventListener('online', cb);
    window.removeEventListener('offline', cb);
  };
}
export function useOnline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
}

function formatOffset(ms: number): string {
  const hours = Math.round(ms / 3_600_000);
  if (hours === 0) return 'real time';
  const days = Math.floor(Math.abs(hours) / 24);
  const rem = Math.abs(hours) % 24;
  return `${hours < 0 ? '−' : '+'}${days ? `${days}d` : ''}${rem ? `${rem}h` : ''}`;
}

function AccountMenu() {
  const { me, org, role } = useSession();
  const client = useQueryClient();
  const router = useRouter();
  const toast = useToast();
  const signOut = async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } finally {
      setCsrfToken(null);
      client.clear();
      window.location.assign('/login');
    }
  };
  const switchTo = async (organizationId: string) => {
    try {
      await api('/auth/switch-organization', { method: 'POST', body: { organizationId } });
      await client.invalidateQueries();
      router.push('/today');
    } catch (err) {
      toast.error('Could not switch studio', (err as Error).message);
    }
  };
  return (
    <Menu
      direction="up"
      align="left"
      trigger={(p) => (
        <button type="button" className="account-button" {...p}>
          <span className="avatar">{initials(me.user.name)}</span>
          <span className="grow" style={{ lineHeight: 1.25 }}>
            <span className="truncate" style={{ display: 'block', fontWeight: 500 }}>
              {me.user.name}
            </span>
            <span className="truncate muted xsmall" style={{ display: 'block' }}>
              {org.name} · {ROLE_LABELS[role]}
            </span>
          </span>
        </button>
      )}
    >
      {(close) => (
        <>
          <div className="menu-label">{me.user.email}</div>
          {me.memberships.length > 1 ? (
            <>
              <MenuSeparator />
              <div className="menu-label">Switch studio</div>
              {me.memberships.map((m) => (
                <MenuItem
                  key={m.organizationId}
                  icon={m.organizationId === org.id ? <Check /> : <span style={{ width: 15 }} />}
                  onSelect={() => {
                    close();
                    if (m.organizationId !== org.id) void switchTo(m.organizationId);
                  }}
                >
                  {m.organizationName}
                </MenuItem>
              ))}
            </>
          ) : null}
          <MenuSeparator />
          <MenuItem href="/settings" icon={<Settings />}>
            Studio settings
          </MenuItem>
          <MenuItem icon={<LogOut />} onSelect={() => void signOut()}>
            Sign out
          </MenuItem>
        </>
      )}
    </Menu>
  );
}

function NavContent({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const { me } = useSession();
  const env = me.environment;
  return (
    <>
      <Wordmark />
      <nav aria-label="Main">
        {NAV.map((group, i) => (
          <ul className="nav-list nav-group" key={i}>
            {group.map((item) => {
              const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    className="nav-link"
                    aria-current={active ? 'page' : undefined}
                    onClick={onNavigate}
                  >
                    {item.icon}
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        ))}
      </nav>
      <div className="nav-foot">
        {env.demoMode ? (
          <Link
            href="/settings/system"
            className="demo-chip"
            onClick={onNavigate}
            title="Demo mode: payments are simulated and email is preview-only"
          >
            <Clock aria-hidden />
            <span>
              Demo mode · clock {formatOffset(env.clockOffsetMs)}
              <span style={{ display: 'block' }} className="muted">
                {env.paymentProvider === 'simulator' ? 'Simulated payments' : 'Stripe test mode'} ·{' '}
                {env.emailProvider === 'preview' ? 'email preview' : 'SMTP'}
              </span>
            </span>
          </Link>
        ) : env.paymentProvider === 'stripe' ? (
          <span className="demo-chip">
            <CircleDollarSign aria-hidden /> Stripe test mode
          </span>
        ) : null}
        <AccountMenu />
      </div>
    </>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const [navOpen, setNavOpen] = useState(false);
  const online = useOnline();
  const pathname = usePathname();
  useEffect(() => {
    setNavOpen(false);
  }, [pathname]);
  return (
    <div className="shell">
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      {navOpen ? (
        <button
          type="button"
          className="nav-scrim"
          aria-label="Close menu"
          onClick={() => setNavOpen(false)}
        />
      ) : null}
      <aside className={`nav${navOpen ? ' open' : ''}`}>
        <NavContent onNavigate={() => setNavOpen(false)} />
      </aside>
      <div className="main">
        <div className="mobile-bar">
          <Button
            variant="ghost"
            icon={<MenuIcon />}
            label="Open menu"
            onClick={() => setNavOpen(true)}
            aria-expanded={navOpen}
          />
          <Wordmark />
        </div>
        {!online ? (
          <div className="banner warn" role="status">
            <WifiOff aria-hidden /> You are offline. You can keep reading what is on screen; changes cannot be
            saved until you reconnect.
          </div>
        ) : null}
        <main id="main" tabIndex={-1} style={{ outline: 'none' }}>
          {children}
        </main>
      </div>
    </div>
  );
}
