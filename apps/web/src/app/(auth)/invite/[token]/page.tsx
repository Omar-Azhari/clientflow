'use client';

import { ROLE_LABELS, type Role } from '@clientflow/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, LinkButton } from '@/components/ui/button';
import { Field, FormError, Input } from '@/components/ui/field';
import { useTitle } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/states';
import { api, isApiError, type ApiError } from '@/lib/api';
import { ME_KEY } from '@/lib/session';

export default function InvitePage() {
  useTitle('Join a studio');
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const client = useQueryClient();
  const invite = useQuery({
    queryKey: ['invite', token],
    queryFn: () =>
      api<{ organizationName: string; email: string; role: Role; existingAccount: boolean }>(
        `/auth/invites/${encodeURIComponent(token)}`,
      ),
    retry: false,
  });
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  if (invite.isPending) {
    return (
      <div className="auth-card stack">
        <Skeleton width={220} height={22} />
        <Skeleton width="80%" />
      </div>
    );
  }
  if (invite.error) {
    const gone = isApiError(invite.error) && invite.error.status === 410;
    return (
      <div className="auth-card stack">
        <h1>{gone ? 'This invitation has expired' : 'Invitation not found'}</h1>
        <p className="ink-2">
          {gone
            ? 'Invitations last seven days and work once. Ask the studio owner to send a new one.'
            : 'Check that you opened the full link from the email, or ask for a new invitation.'}
        </p>
        <LinkButton href="/login">Go to sign in</LinkButton>
      </div>
    );
  }
  const data = invite.data;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/auth/invites/${encodeURIComponent(token)}/accept`, {
        method: 'POST',
        body: { name: name.trim() || data.email, password },
      });
      await client.invalidateQueries({ queryKey: ME_KEY });
      router.replace('/today');
    } catch (err) {
      setError(isApiError(err) ? err : null);
      setBusy(false);
    }
  };
  return (
    <div className="auth-card">
      <h1>Join {data.organizationName}</h1>
      <p className="muted" style={{ marginBottom: 24 }}>
        You were invited as <strong style={{ color: 'var(--ink)' }}>{ROLE_LABELS[data.role]}</strong> using{' '}
        {data.email}.
      </p>
      <form className="stack" onSubmit={submit} noValidate>
        {data.existingAccount ? (
          <p className="notice">
            This email already has a ClientFlow account. Enter its password to add {data.organizationName} to
            it.
          </p>
        ) : (
          <Field label="Your name">
            <Input autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </Field>
        )}
        <Field
          label={data.existingAccount ? 'Password' : 'Choose a password'}
          hint={data.existingAccount ? undefined : 'At least 10 characters.'}
        >
          <Input
            type="password"
            autoComplete={data.existingAccount ? 'current-password' : 'new-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <FormError error={error} />
        <Button type="submit" variant="primary" busy={busy} style={{ width: '100%' }}>
          Accept invitation
        </Button>
      </form>
    </div>
  );
}
