'use client';

import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useToast } from '@/components/ui/toast';
import type { ApiError } from './api';

interface Options<TRes, TVars> {
  /** Toast shown on success. */
  success?: string | ((res: TRes, vars: TVars) => string);
  /** Query key prefixes to refetch after success. */
  invalidate?: QueryKey[];
  onSuccess?: (res: TRes, vars: TVars) => void;
  /** Toast title on failure; set to false when the error is shown inline instead. */
  errorTitle?: string | false;
}

/** useMutation with the app's conventions: refetch affected views, toast the outcome. */
export function useApiMutation<TVars = void, TRes = unknown>(
  fn: (vars: TVars) => Promise<TRes>,
  options: Options<TRes, TVars> = {},
) {
  const client = useQueryClient();
  const toast = useToast();
  return useMutation<TRes, ApiError, TVars>({
    mutationFn: fn,
    onSuccess: async (res, vars) => {
      await Promise.all((options.invalidate ?? []).map((key) => client.invalidateQueries({ queryKey: key })));
      if (options.success)
        toast.success(typeof options.success === 'function' ? options.success(res, vars) : options.success);
      options.onSuccess?.(res, vars);
    },
    onError: (err) => {
      if (options.errorTitle === false) return;
      toast.error(options.errorTitle ?? 'That did not work', err.message);
    },
  });
}

/** Keys most mutations touch; kept in one place so views stay consistent. */
export const K = {
  today: ['today'] as const,
  enquiries: ['enquiries'] as const,
  enquiry: (id: string) => ['enquiry', id] as const,
  clients: ['clients'] as const,
  client: (id: string) => ['client', id] as const,
  quotes: ['quotes'] as const,
  quote: (id: string) => ['quote', id] as const,
  invoices: ['invoices'] as const,
  invoice: (id: string) => ['invoice', id] as const,
  calendar: ['calendar'] as const,
  booking: (id: string) => ['booking', id] as const,
  settings: (part: string) => ['settings', part] as const,
  outbox: ['outbox'] as const,
  reminders: ['reminders'] as const,
  reports: ['reports'] as const,
};
