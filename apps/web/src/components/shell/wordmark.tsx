import Link from 'next/link';

/** Small ledger-page mark and wordmark. Deliberately quiet. */
export function Mark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden>
      <rect x="1.75" y="1.75" width="14.5" height="14.5" rx="2.5" stroke="#1F1D1A" strokeWidth="1.5" />
      <path d="M6.25 2v14" stroke="#7A2E3A" strokeWidth="1.5" />
      <path d="M8.75 7h5M8.75 10.5h3.5" stroke="#1F1D1A" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function Wordmark({ href = '/today' }: { href?: string }) {
  return (
    <Link href={href} className="wordmark" aria-label="ClientFlow home">
      <Mark />
      ClientFlow
    </Link>
  );
}
