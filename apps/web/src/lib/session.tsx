'use client';

import type { MeResponse, OrganizationSettings, Role } from '@clientflow/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { api, setCsrfToken } from './api';
import { createFormatter, type Formatter } from './format';

export const ME_KEY = ['me'] as const;

export async function fetchMe(): Promise<MeResponse> {
  const me = await api<MeResponse>('/auth/me');
  setCsrfToken(me.csrfToken);
  return me;
}

export function useMeQuery() {
  return useQuery({ queryKey: ME_KEY, queryFn: fetchMe, staleTime: 60_000, retry: false });
}

interface SessionValue {
  me: MeResponse;
  org: OrganizationSettings;
  role: Role;
  /** Owner or staff: may change records. */
  canWrite: boolean;
  isOwner: boolean;
  f: Formatter;
  /** Server time, including the demo clock offset. */
  now: () => Date;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ me, children }: { me: MeResponse; children: ReactNode }) {
  const value = useMemo<SessionValue | null>(() => {
    if (!me.organization || !me.role) return null;
    const offset = me.environment.clockOffsetMs;
    const nowMs = () => Date.now() + offset;
    return {
      me,
      org: me.organization,
      role: me.role,
      canWrite: me.role !== 'readonly',
      isOwner: me.role === 'owner',
      f: createFormatter(me.organization.timezone, me.organization.currency, me.organization.locale, nowMs),
      now: () => new Date(nowMs()),
    };
  }, [me]);
  if (!value) return null;
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside the workspace');
  return value;
}

export function useFormat(): Formatter {
  return useSession().f;
}

/** Invalidate everything after a change that touches many views (e.g. demo clock, org switch). */
export function useRefreshAll() {
  const client = useQueryClient();
  return () => client.invalidateQueries();
}
