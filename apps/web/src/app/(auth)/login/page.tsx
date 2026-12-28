'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FormError, Input } from '@/components/ui/field';
import { useTitle } from '@/components/ui/page';
import { api, isApiError, type ApiError } from '@/lib/api';
import { ME_KEY } from '@/lib/session';

const DEMO = [
  { email: 'owner@northline.example', who: 'Mara Ellison', role: 'Owner, Northline Studio' },
  { email: 'staff@northline.example', who: 'Theo Park', role: 'Staff, Northline Studio' },
  { email: 'viewer@northline.example', who: 'Ivy Chen', role: 'Read-only, Northline Studio' },
  { email: 'owner@harbourpine.example', who: 'Harper Lowe', role: 'Owner, Harbour & Pine (NZ)' },
];

function safeNext(next: string | null): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/login')) return '/today';
  return next;
}

function LoginForm() {
  useTitle('Sign in');
  const router = useRouter();
  const params = useSearchParams();
  const client = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const health = useQuery({
    queryKey: ['health'],
    queryFn: () => api<{ demoMode: boolean }>('/health/ready'),
    retry: false,
    staleTime: Infinity,
  });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/auth/login', { method: 'POST', body: { email: email.trim(), password } });
      await client.invalidateQueries({ queryKey: ME_KEY });
      router.replace(safeNext(params.get('next')));
    } catch (err) {
      setError(isApiError(err) ? err : null);
      setBusy(false);
    }
  };

  return (
    <div className="auth-card">
      <h1>Sign in</h1>
      <p className="muted" style={{ marginBottom: 24 }}>
        New to ClientFlow?{' '}
        <Link href="/signup" style={{ color: 'var(--accent)' }}>
          Create a studio
        </Link>
      </p>
      <form className="stack" onSubmit={submit} noValidate>
        <Field label="Email">
          <Input
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoFocus
          />
        </Field>
        <Field label="Password">
          <Input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </Field>
        <FormError
          error={
            error
              ? {
                  message:
                    error.status === 429 ? 'Too many attempts. Wait a minute and try again.' : error.message,
                  requestId: error.status >= 500 ? error.requestId : undefined,
                }
              : null
          }
        />
        <Button type="submit" variant="primary" busy={busy} style={{ width: '100%' }} icon={<ArrowRight />}>
          Sign in
        </Button>
      </form>
      {health.data?.demoMode ? (
        <section className="demo-accounts" aria-labelledby="demo-accounts">
          <header id="demo-accounts">
            <strong>Demo accounts</strong>{' '}
            <span className="muted">· password clientflow-demo · fictional data</span>
          </header>
          {DEMO.map((d) => (
            <button
              key={d.email}
              type="button"
              onClick={() => {
                setEmail(d.email);
                setPassword('clientflow-demo');
              }}
            >
              <span>
                <span style={{ fontWeight: 500 }}>{d.who}</span>
                <span className="muted" style={{ display: 'block' }}>
                  {d.role}
                </span>
              </span>
              <span className="muted xsmall">Fill in</span>
            </button>
          ))}
        </section>
      ) : null}
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginForm />
    </Suspense>
  );
}
