'use client';

import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FormError, Input, Select } from '@/components/ui/field';
import { useTitle } from '@/components/ui/page';
import { api, isApiError, type ApiError } from '@/lib/api';
import { CURRENCIES, guessZone, timeZones } from '@/lib/regions';
import { ME_KEY } from '@/lib/session';

export default function SignupPage() {
  useTitle('Create a studio');
  const router = useRouter();
  const client = useQueryClient();
  const zones = useMemo(timeZones, []);
  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
    organizationName: '',
    timezone: guessZone(),
    currency: 'AUD',
    taxLabel: 'GST',
    taxRate: '10',
    taxMode: 'inclusive' as 'inclusive' | 'exclusive',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [touched, setTouched] = useState(false);
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));

  const rateBps = Math.round(Number(form.taxRate) * 100);
  const problems: Partial<Record<keyof typeof form, string>> = {};
  if (!form.name.trim()) problems.name = 'Enter your name.';
  if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) problems.email = 'Enter a valid email address.';
  if (form.password.length < 10) problems.password = 'Use at least 10 characters.';
  if (form.organizationName.trim().length < 2) problems.organizationName = 'Enter your studio name.';
  if (!Number.isFinite(rateBps) || rateBps < 0 || rateBps > 10000 || form.taxRate.trim() === '')
    problems.taxRate = 'Enter a rate between 0 and 100.';
  const fieldErrors = { ...(error?.fieldErrors ?? {}) };
  const err = (k: keyof typeof form, apiKey: string = k) =>
    (touched ? problems[k] : undefined) ?? fieldErrors[apiKey] ?? null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (Object.keys(problems).length) return;
    setBusy(true);
    setError(null);
    try {
      await api('/auth/signup', {
        method: 'POST',
        body: {
          name: form.name.trim(),
          email: form.email.trim(),
          password: form.password,
          organizationName: form.organizationName.trim(),
          timezone: form.timezone,
          currency: form.currency,
          taxLabel: form.taxLabel.trim() || 'Tax',
          taxRateBps: rateBps,
          taxMode: form.taxMode,
        },
      });
      await client.invalidateQueries({ queryKey: ME_KEY });
      router.replace('/today');
    } catch (e2) {
      setError(isApiError(e2) ? e2 : null);
      setBusy(false);
    }
  };

  return (
    <div className="auth-card" style={{ width: 'min(480px, 100%)' }}>
      <h1>Create your studio</h1>
      <p className="muted" style={{ marginBottom: 24 }}>
        Already using ClientFlow?{' '}
        <Link href="/login" style={{ color: 'var(--accent)' }}>
          Sign in
        </Link>
      </p>
      <form className="stack" onSubmit={submit} noValidate>
        <div className="form-grid">
          <Field label="Your name" error={err('name')}>
            <Input autoComplete="name" value={form.name} onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field label="Studio name" error={err('organizationName')}>
            <Input
              autoComplete="organization"
              value={form.organizationName}
              onChange={(e) => set('organizationName', e.target.value)}
            />
          </Field>
          <Field label="Email" className="span-2" error={err('email')}>
            <Input
              type="email"
              autoComplete="email"
              value={form.email}
              onChange={(e) => set('email', e.target.value)}
            />
          </Field>
          <Field
            label="Password"
            className="span-2"
            hint="At least 10 characters. A short phrase works well."
            error={err('password')}
          >
            <Input
              type="password"
              autoComplete="new-password"
              value={form.password}
              onChange={(e) => set('password', e.target.value)}
            />
          </Field>
          <Field
            label="Timezone"
            className="span-2"
            hint="Used for your calendar, due dates and what counts as “today”."
          >
            <Select value={form.timezone} onChange={(e) => set('timezone', e.target.value)}>
              {zones.map((z) => (
                <option key={z} value={z}>
                  {z.replace(/_/g, ' ')}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Currency" hint="Fixed once you send your first quote.">
            <Select
              value={form.currency}
              onChange={(e) => {
                const c = CURRENCIES.find((x) => x[0] === e.target.value);
                setForm((f) => ({
                  ...f,
                  currency: e.target.value,
                  taxLabel: c?.[2] ?? f.taxLabel,
                  taxRate: c ? String(c[3] / 100) : f.taxRate,
                  taxMode: c?.[4] ?? f.taxMode,
                }));
              }}
            >
              {CURRENCIES.map(([code, label]) => (
                <option key={code} value={code}>
                  {code} · {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Tax label">
            <Input value={form.taxLabel} onChange={(e) => set('taxLabel', e.target.value)} maxLength={20} />
          </Field>
          <Field label="Tax rate" error={err('taxRate', 'taxRateBps')}>
            <div className="input-affix">
              <input
                className="input num"
                inputMode="decimal"
                value={form.taxRate}
                onChange={(e) => set('taxRate', e.target.value)}
                aria-label="Tax rate percent"
              />
              <span className="affix">%</span>
            </div>
          </Field>
          <Field label="Prices are">
            <Select
              value={form.taxMode}
              onChange={(e) => set('taxMode', e.target.value as 'inclusive' | 'exclusive')}
            >
              <option value="inclusive">Tax inclusive</option>
              <option value="exclusive">Tax exclusive (added on top)</option>
            </Select>
          </Field>
        </div>
        <p className="notice xsmall">
          ClientFlow applies the tax rate you enter. It does not decide what tax you owe; check with your
          accountant.
        </p>
        <FormError error={error && !Object.keys(error.fieldErrors).length ? error : null} />
        <Button type="submit" variant="primary" busy={busy} style={{ width: '100%' }}>
          Create studio
        </Button>
      </form>
    </div>
  );
}
