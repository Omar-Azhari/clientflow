/**
 * Thin fetch wrapper for the ClientFlow API. The browser only talks to this
 * origin; Next rewrites /api/* to the Nest service, so cookies stay
 * first-party. Unsafe requests carry the session-bound CSRF token plus a
 * custom header that a cross-site form cannot set.
 */
import type { ApiErrorBody } from '@clientflow/shared';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** Field-level messages from a 400 VALIDATION_FAILED response, keyed by field path. */
  get fieldErrors(): Record<string, string> {
    const out: Record<string, string> = {};
    const details = this.details as { field?: string; message?: string }[] | undefined;
    if (Array.isArray(details)) {
      for (const d of details) if (d?.field && d.message && !out[d.field]) out[d.field] = d.message;
    }
    return out;
  }
}

let csrfToken: string | null = null;
export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
interface RequestOptions {
  method?: Method;
  body?: unknown;
  signal?: AbortSignal;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { accept: 'application/json' };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET') {
    headers['x-requested-with'] = 'clientflow';
    if (csrfToken) headers['x-csrf-token'] = csrfToken;
  }
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      credentials: 'same-origin',
      cache: 'no-store',
      signal: options.signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    throw new ApiError(
      0,
      offline ? 'OFFLINE' : 'NETWORK',
      offline
        ? 'You are offline. Nothing was saved; try again when you reconnect.'
        : 'ClientFlow could not be reached. Nothing was saved; check your connection and try again.',
    );
  }
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  if (!response.ok) {
    const body = (json as ApiErrorBody | undefined)?.error;
    throw new ApiError(
      response.status,
      body?.code ?? `HTTP_${response.status}`,
      body?.message ??
        (response.status >= 500
          ? 'Something went wrong on our side. Try again in a moment.'
          : 'The request could not be completed.'),
      body?.details,
      body?.requestId ?? response.headers.get('x-request-id') ?? undefined,
    );
  }
  return json as T;
}

export function isApiError(err: unknown): err is ApiError {
  return err instanceof ApiError;
}

/** Build a query string, dropping empty values. */
export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const s = search.toString();
  return s ? `?${s}` : '';
}
