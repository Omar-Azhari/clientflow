'use client';

import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ToastProvider } from '@/components/ui/toast';
import { isApiError } from '@/lib/api';

function redirectToLogin() {
  if (typeof window === 'undefined') return;
  const path = window.location.pathname;
  if (
    path.startsWith('/login') ||
    path.startsWith('/signup') ||
    path.startsWith('/invite') ||
    path.startsWith('/portal')
  )
    return;
  window.location.assign(`/login?next=${encodeURIComponent(path + window.location.search)}`);
}

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        queryCache: new QueryCache({
          onError: (err, query) => {
            if (isApiError(err) && err.status === 401 && query.queryKey[0] !== 'me') redirectToLogin();
          },
        }),
        mutationCache: new MutationCache({
          onError: (err) => {
            if (isApiError(err) && err.status === 401) redirectToLogin();
          },
        }),
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            refetchOnWindowFocus: true,
            retry: (count, err) => {
              if (isApiError(err) && (err.status === 0 || err.status >= 500)) return count < 2;
              return false;
            },
          },
        },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
}
