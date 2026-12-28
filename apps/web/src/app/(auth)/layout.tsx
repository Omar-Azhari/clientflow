import type { ReactNode } from 'react';
import { Wordmark } from '@/components/shell/wordmark';

const STEPS: [string, string][] = [
  ['Enquiry', 'captured, owned, followed up'],
  ['Proposal', 'priced server-side, accepted once'],
  ['Booking', 'checked for clashes'],
  ['Deposit and balance', 'invoiced from the accepted total'],
  ['Payment', 'reconciled against the ledger'],
];

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth">
      <aside className="auth-side">
        <Wordmark href="/login" />
        <div>
          <blockquote>From first enquiry to final payment, kept in one tidy ledger.</blockquote>
          <div className="ledger" aria-label="What ClientFlow tracks">
            {STEPS.map(([k, v]) => (
              <div key={k}>
                <span style={{ color: 'var(--ink)', fontWeight: 500 }}>{k}</span>
                <span>{v}</span>
              </div>
            ))}
          </div>
        </div>
        <p className="muted xsmall">For photographers and small studios.</p>
      </aside>
      <main className="auth-main">{children}</main>
    </div>
  );
}
