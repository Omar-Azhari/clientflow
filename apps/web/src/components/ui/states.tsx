'use client';

import { CircleAlert, Lock, RotateCcw, WifiOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { isApiError } from '@/lib/api';
import { Button } from './button';

export function Skeleton({
  width = '100%',
  height = 12,
  style,
}: {
  width?: number | string;
  height?: number;
  style?: React.CSSProperties;
}) {
  return <span className="skeleton" style={{ width, height, ...style }} aria-hidden />;
}

/** Placeholder rows shaped like the table they stand in for. */
export function SkeletonTable({ columns = 5, rows = 6 }: { columns?: number; rows?: number }) {
  return (
    <div className="table-wrap" aria-busy="true" aria-label="Loading">
      <table className="table">
        <thead>
          <tr>
            {Array.from({ length: columns }, (_, i) => (
              <th key={i}>
                <Skeleton width={i === 0 ? 120 : 64} height={10} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }, (_, r) => (
            <tr key={r}>
              {Array.from({ length: columns }, (_, c) => (
                <td key={c}>
                  <Skeleton
                    width={c === 0 ? `${60 + ((r * 13) % 30)}%` : `${40 + ((r * 7 + c * 11) % 40)}%`}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SkeletonPanel({ lines = 4 }: { lines?: number }) {
  return (
    <div className="panel" aria-busy="true" aria-label="Loading">
      <div className="panel-head">
        <Skeleton width={140} height={12} />
      </div>
      <div className="panel-body stack-s">
        {Array.from({ length: lines }, (_, i) => (
          <Skeleton key={i} width={`${55 + ((i * 17) % 40)}%`} />
        ))}
      </div>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  children,
  actions,
  center,
}: {
  icon?: ReactNode;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  center?: boolean;
}) {
  return (
    <div className={`empty${center ? ' center' : ''}`}>
      {icon ? <span className="state-icon">{icon}</span> : null}
      <h3>{title}</h3>
      {children ? <p>{children}</p> : null}
      {actions ? <div className="actions">{actions}</div> : null}
    </div>
  );
}

/** Error state for a failed load, with retry and the request reference for support. */
export function ErrorState({
  error,
  onRetry,
  title,
}: {
  error: unknown;
  onRetry?: () => void;
  title?: string;
}) {
  if (isApiError(error) && error.status === 403) return <PermissionState message={error.message} />;
  const offline = isApiError(error) && (error.code === 'OFFLINE' || error.code === 'NETWORK');
  const notFound = isApiError(error) && error.status === 404;
  return (
    <div className="panel">
      <EmptyState
        icon={offline ? <WifiOff /> : <CircleAlert />}
        title={
          title ?? (notFound ? 'Not found' : offline ? 'Connection problem' : 'This could not be loaded')
        }
        actions={
          onRetry && !notFound ? (
            <Button icon={<RotateCcw />} onClick={onRetry}>
              Try again
            </Button>
          ) : undefined
        }
      >
        {notFound
          ? 'It may have been removed, or it belongs to a different studio.'
          : isApiError(error)
            ? error.message
            : 'An unexpected error occurred.'}
        {isApiError(error) && error.requestId ? (
          <span className="request-id" style={{ display: 'block', marginTop: 6 }}>
            Reference {error.requestId}
          </span>
        ) : null}
      </EmptyState>
    </div>
  );
}

export function PermissionState({ message }: { message?: string }) {
  return (
    <div className="panel">
      <EmptyState icon={<Lock />} title="You don't have access to this">
        {message ??
          'Your role does not include this area. An owner of the studio can change your role in Settings → Team.'}
      </EmptyState>
    </div>
  );
}

/** Inline note shown instead of an action a read-only member cannot take. */
export function ReadOnlyNote({ children }: { children?: ReactNode }) {
  return (
    <span className="row muted small">
      <Lock size={13} aria-hidden />
      {children ?? 'View-only access'}
    </span>
  );
}
