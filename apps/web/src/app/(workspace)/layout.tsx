'use client';

import { LogOut } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { AppShell } from '@/components/shell/app-shell';
import { Mark } from '@/components/shell/wordmark';
import { Button } from '@/components/ui/button';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/states';
import { api, isApiError } from '@/lib/api';
import { SessionProvider, useMeQuery } from '@/lib/session';

function ShellSkeleton() {
  return (
    <div className="shell" aria-busy="true" aria-label="Loading ClientFlow">
      <aside className="nav">
        <div className="wordmark">
          <Mark /> ClientFlow
        </div>
        <div className="stack-s" style={{ padding: '0 8px' }}>
          {Array.from({ length: 9 }, (_, i) => (
            <Skeleton key={i} width={`${50 + ((i * 19) % 40)}%`} height={14} style={{ margin: '9px 0' }} />
          ))}
        </div>
      </aside>
      <div className="content stack">
        <Skeleton width={220} height={22} />
        <Skeleton width="60%" />
        <Skeleton width="80%" />
      </div>
    </div>
  );
}

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  const me = useMeQuery();
  const router = useRouter();
  const pathname = usePathname();
  const unauthorised = isApiError(me.error) && me.error.status === 401;

  useEffect(() => {
    if (unauthorised) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [unauthorised, router, pathname]);

  if (me.isPending || unauthorised) return <ShellSkeleton />;
  if (me.error) {
    return (
      <div className="content narrow">
        <ErrorState error={me.error} onRetry={() => void me.refetch()} title="ClientFlow could not start" />
      </div>
    );
  }
  if (!me.data.organization) {
    return (
      <div className="content narrow">
        <div className="panel">
          <EmptyState
            title="You are not a member of any studio"
            actions={
              <Button
                icon={<LogOut />}
                onClick={async () => {
                  await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
                  window.location.assign('/login');
                }}
              >
                Sign out
              </Button>
            }
          >
            Your access may have been removed. Ask the studio owner for a new invitation, or create a studio
            of your own after signing out.
          </EmptyState>
        </div>
      </div>
    );
  }
  return (
    <SessionProvider me={me.data}>
      <AppShell>{children}</AppShell>
    </SessionProvider>
  );
}
