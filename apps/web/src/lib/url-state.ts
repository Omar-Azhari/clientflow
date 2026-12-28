'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';

/**
 * List filters live in the URL so a filtered view can be bookmarked, shared
 * with a teammate and restored with the back button.
 */
export function useUrlState() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const get = useCallback((k: string) => params.get(k) ?? '', [params]);
  const set = useCallback(
    (next: Record<string, string | null>) => {
      const p = new URLSearchParams(params.toString());
      for (const [k, v] of Object.entries(next)) {
        if (v === null || v === '') p.delete(k);
        else p.set(k, v);
      }
      if (!('page' in next)) p.delete('page');
      const s = p.toString();
      router.replace(`${pathname}${s ? `?${s}` : ''}`, { scroll: false });
    },
    [params, router, pathname],
  );
  return { get, set };
}

/** A search box that writes to the URL after the user pauses typing. */
export function useDebouncedSearch(key = 'q') {
  const { get, set } = useUrlState();
  const [value, setValue] = useState(get(key));
  useEffect(() => {
    const t = window.setTimeout(() => {
      if (value !== get(key)) set({ [key]: value || null });
    }, 300);
    return () => window.clearTimeout(t);
  }, [value, key, get, set]);
  return [value, setValue] as const;
}
