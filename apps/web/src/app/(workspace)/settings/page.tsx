'use client';

import type { OrganizationSettings } from '@clientflow/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FormError, Input, Select, Textarea } from '@/components/ui/field';
import { PageHeader, Panel, useTitle } from '@/components/ui/page';
import { ErrorState, ReadOnlyNote, SkeletonPanel } from '@/components/ui/states';
import { api, isApiError } from '@/lib/api';
import { K, useApiMutation } from '@/lib/mutations';
import { CURRENCIES, timeZones } from '@/lib/regions';
import { ME_KEY, useSession } from '@/lib/session';

type Form = {
  name: string;
  email: string;
  phone: string;
  website: string;
  address: string;
  timezone: string;
  currency: string;
  taxLabel: string;
  taxRate: string;
  taxMode: 'inclusive' | 'exclusive';
  taxRegistration: string;
  roundingMode: 'half_up' | 'half_even';
  quotePrefix: string;
  invoicePrefix: string;
  deposit: string;
  depositDueDays: string;
  balanceDueDaysBeforeEvent: string;
  quoteValidityDays: string;
  paymentTermsDays: string;
  brandColor: string;
  portalDisplayName: string;
  portalIntro: string;
  cancellationPolicy: string;
  defaultTerms: string;
};

function toForm(o: OrganizationSettings): Form {
  return {
    name: o.name,
    email: o.email ?? '',
    phone: o.phone ?? '',
    website: o.website ?? '',
    address: o.address ?? '',
    timezone: o.timezone,
    currency: o.currency,
    taxLabel: o.taxLabel,
    taxRate: String(o.taxRateBps / 100),
    taxMode: o.taxMode,
    taxRegistration: o.taxRegistration ?? '',
    roundingMode: o.roundingMode,
    quotePrefix: o.quotePrefix,
    invoicePrefix: o.invoicePrefix,
    deposit: String(o.defaultDepositBps / 100),
    depositDueDays: String(o.depositDueDays),
    balanceDueDaysBeforeEvent: String(o.balanceDueDaysBeforeEvent),
    quoteValidityDays: String(o.quoteValidityDays),
    paymentTermsDays: String(o.paymentTermsDays),
    brandColor: o.brandColor,
    portalDisplayName: o.portalDisplayName ?? '',
    portalIntro: o.portalIntro ?? '',
    cancellationPolicy: o.cancellationPolicy ?? '',
    defaultTerms: o.defaultTerms ?? '',
  };
}

const pct = (s: string) => {
  const n = Number(s);
  return s.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= 100 && Math.round(n * 100) === n * 100
    ? Math.round(n * 100)
    : null;
};
const int = (s: string, min: number, max: number) => {
  const n = Number(s);
  return s.trim() !== '' && Number.isInteger(n) && n >= min && n <= max ? n : null;
};

const SWATCH_NAMES: Record<string, string> = {
  '#7A2E3A': 'Burgundy',
  '#5B3A6B': 'Plum',
  '#2F4F6F': 'Ink blue',
  '#2E5D4B': 'Forest',
  '#5A4A1F': 'Bronze',
  '#6B3B24': 'Rust',
  '#3A3A3A': 'Graphite',
};

export default function StudioSettingsPage() {
  useTitle('Studio settings');
  const { isOwner } = useSession();
  const qc = useQueryClient();
  const org = useQuery({
    queryKey: K.settings('organization'),
    queryFn: () => api<OrganizationSettings>('/settings/organization'),
  });
  const palette = useQuery({
    queryKey: K.settings('palette'),
    queryFn: () => api<string[]>('/settings/brand-palette'),
    staleTime: Infinity,
  });
  const zones = useMemo(timeZones, []);
  const [form, setForm] = useState<Form | null>(null);
  useEffect(() => {
    if (org.data && !form) setForm(toForm(org.data));
  }, [org.data, form]);

  const errors = form
    ? {
        name: form.name.trim().length < 2 ? 'Use at least 2 characters.' : null,
        taxRate: pct(form.taxRate) === null ? 'A rate from 0 to 100, up to two decimals.' : null,
        deposit: pct(form.deposit) === null ? 'A percentage from 0 to 100.' : null,
        quotePrefix: /^[A-Z0-9-]{1,8}$/.test(form.quotePrefix)
          ? null
          : 'Up to 8 capital letters, digits or dashes.',
        invoicePrefix: /^[A-Z0-9-]{1,8}$/.test(form.invoicePrefix)
          ? null
          : 'Up to 8 capital letters, digits or dashes.',
        depositDueDays: int(form.depositDueDays, 0, 90) === null ? '0 to 90 days.' : null,
        balanceDueDaysBeforeEvent:
          int(form.balanceDueDaysBeforeEvent, 0, 180) === null ? '0 to 180 days.' : null,
        quoteValidityDays: int(form.quoteValidityDays, 1, 180) === null ? '1 to 180 days.' : null,
        paymentTermsDays: int(form.paymentTermsDays, 0, 120) === null ? '0 to 120 days.' : null,
      }
    : {};
  const invalid = Object.values(errors).some(Boolean);
  const dirty = Boolean(form && org.data && JSON.stringify(form) !== JSON.stringify(toForm(org.data)));

  const save = useApiMutation(
    () => {
      const f = form!;
      return api<OrganizationSettings>('/settings/organization', {
        method: 'PATCH',
        body: {
          name: f.name.trim(),
          email: f.email.trim() || undefined,
          phone: f.phone.trim(),
          website: f.website.trim(),
          address: f.address.trim(),
          timezone: f.timezone,
          currency: org.data?.currencyLocked ? undefined : f.currency,
          taxLabel: f.taxLabel.trim(),
          taxRateBps: pct(f.taxRate)!,
          taxMode: f.taxMode,
          taxRegistration: f.taxRegistration.trim(),
          roundingMode: f.roundingMode,
          quotePrefix: f.quotePrefix,
          invoicePrefix: f.invoicePrefix,
          defaultDepositBps: pct(f.deposit)!,
          depositDueDays: int(f.depositDueDays, 0, 90)!,
          balanceDueDaysBeforeEvent: int(f.balanceDueDaysBeforeEvent, 0, 180)!,
          quoteValidityDays: int(f.quoteValidityDays, 1, 180)!,
          paymentTermsDays: int(f.paymentTermsDays, 0, 120)!,
          brandColor: f.brandColor,
          portalDisplayName: f.portalDisplayName.trim(),
          portalIntro: f.portalIntro.trim(),
          cancellationPolicy: f.cancellationPolicy.trim(),
          defaultTerms: f.defaultTerms.trim(),
        },
      });
    },
    {
      invalidate: [K.settings('organization')],
      success: 'Settings saved',
      errorTitle: false,
      onSuccess: (o) => {
        setForm(toForm(o));
        void qc.invalidateQueries({ queryKey: ME_KEY });
      },
    },
  );

  if (org.isPending || !form) {
    return org.error ? (
      <ErrorState error={org.error} onRetry={() => void org.refetch()} />
    ) : (
      <SkeletonPanel lines={8} />
    );
  }
  const o = org.data!;
  const set = <Key extends keyof Form>(k: Key, v: Form[Key]) => setForm({ ...form, [k]: v });
  const fe = isApiError(save.error) ? save.error.fieldErrors : {};
  const ro = !isOwner;

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid && dirty) save.mutate();
      }}
    >
      <PageHeader
        title="Studio"
        meta="How your studio appears to clients, and the defaults for new quotes and invoices."
        actions={ro ? <ReadOnlyNote>Only owners can change these</ReadOnlyNote> : null}
      />
      <fieldset disabled={ro} className="stack-l" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <Panel title="Studio details">
          <div className="form-grid">
            <Field label="Studio name" error={errors.name ?? fe.name}>
              <Input value={form.name} onChange={(e) => set('name', e.target.value)} maxLength={120} />
            </Field>
            <Field
              label="Email"
              hint="Shown on proposals and invoices, and used as the reply address."
              error={fe.email}
            >
              <Input
                type="email"
                value={form.email}
                onChange={(e) => set('email', e.target.value)}
                maxLength={254}
              />
            </Field>
            <Field label="Phone" optional>
              <Input
                type="tel"
                value={form.phone}
                onChange={(e) => set('phone', e.target.value)}
                maxLength={40}
              />
            </Field>
            <Field label="Website" optional>
              <Input
                value={form.website}
                onChange={(e) => set('website', e.target.value)}
                maxLength={200}
                placeholder="northline.example"
              />
            </Field>
            <Field label="Address" optional className="span-2" hint="Printed on invoices.">
              <Textarea
                rows={2}
                value={form.address}
                onChange={(e) => set('address', e.target.value)}
                maxLength={300}
              />
            </Field>
          </div>
        </Panel>

        <Panel title="Region">
          <div className="form-grid">
            <Field
              label="Timezone"
              hint="Decides what counts as today, when invoices fall due and how times are shown."
            >
              <Select value={form.timezone} onChange={(e) => set('timezone', e.target.value)}>
                {(zones.includes(form.timezone) ? zones : [form.timezone, ...zones]).map((z) => (
                  <option key={z} value={z}>
                    {z.replace(/_/g, ' ')}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Currency"
              hint={
                o.currencyLocked
                  ? 'Locked: quotes or invoices already exist in this currency.'
                  : 'Locks once you send your first quote.'
              }
            >
              <Select
                value={form.currency}
                onChange={(e) => set('currency', e.target.value)}
                disabled={o.currencyLocked}
              >
                {CURRENCIES.map(([code, label]) => (
                  <option key={code} value={code}>
                    {code} · {label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </Panel>

        <Panel
          title="Tax"
          sub="Applies to new quotes and invoices. Documents already sent keep the rules they were calculated with."
        >
          <div className="form-grid">
            <Field label="Tax name" hint="For example GST or VAT.">
              <Input value={form.taxLabel} onChange={(e) => set('taxLabel', e.target.value)} maxLength={20} />
            </Field>
            <Field label="Rate (%)" error={errors.taxRate}>
              <Input
                value={form.taxRate}
                onChange={(e) => set('taxRate', e.target.value)}
                inputMode="decimal"
                style={{ maxWidth: 140 }}
              />
            </Field>
            <Field label="Prices you enter">
              <Select
                value={form.taxMode}
                onChange={(e) => set('taxMode', e.target.value as Form['taxMode'])}
              >
                <option value="inclusive">Include tax</option>
                <option value="exclusive">Exclude tax (added on top)</option>
              </Select>
            </Field>
            <Field label="Rounding" hint="Applied once per document, on the tax total.">
              <Select
                value={form.roundingMode}
                onChange={(e) => set('roundingMode', e.target.value as Form['roundingMode'])}
              >
                <option value="half_up">Round half up</option>
                <option value="half_even">Round half to even</option>
              </Select>
            </Field>
            <Field
              label="Tax registration number"
              optional
              className="span-2"
              hint="Printed on invoices, for example your ABN or VAT number."
            >
              <Input
                value={form.taxRegistration}
                onChange={(e) => set('taxRegistration', e.target.value)}
                maxLength={60}
              />
            </Field>
            <p className="span-2 xsmall muted">
              ClientFlow calculates tax exactly as configured here. It does not check these settings against
              local tax rules; confirm them with your accountant.
            </p>
          </div>
        </Panel>

        <Panel title="Quotes and invoices">
          <div className="form-grid three">
            <Field
              label="Quote prefix"
              error={errors.quotePrefix}
              hint={`Next quotes look like ${form.quotePrefix || '…'}-Q0001`}
            >
              <Input
                value={form.quotePrefix}
                onChange={(e) => set('quotePrefix', e.target.value.toUpperCase())}
                maxLength={8}
              />
            </Field>
            <Field
              label="Invoice prefix"
              error={errors.invoicePrefix}
              hint={`Next invoices look like ${form.invoicePrefix || '…'}-0001`}
            >
              <Input
                value={form.invoicePrefix}
                onChange={(e) => set('invoicePrefix', e.target.value.toUpperCase())}
                maxLength={8}
              />
            </Field>
            <Field label="Quotes valid for (days)" error={errors.quoteValidityDays}>
              <Input
                value={form.quoteValidityDays}
                onChange={(e) => set('quoteValidityDays', e.target.value)}
                inputMode="numeric"
              />
            </Field>
            <Field label="Default deposit (%)" error={errors.deposit}>
              <Input
                value={form.deposit}
                onChange={(e) => set('deposit', e.target.value)}
                inputMode="decimal"
              />
            </Field>
            <Field
              label="Deposit due after (days)"
              error={errors.depositDueDays}
              hint="Counted from acceptance."
            >
              <Input
                value={form.depositDueDays}
                onChange={(e) => set('depositDueDays', e.target.value)}
                inputMode="numeric"
              />
            </Field>
            <Field label="Balance due before event (days)" error={errors.balanceDueDaysBeforeEvent}>
              <Input
                value={form.balanceDueDaysBeforeEvent}
                onChange={(e) => set('balanceDueDaysBeforeEvent', e.target.value)}
                inputMode="numeric"
              />
            </Field>
            <Field label="Other invoices due after (days)" error={errors.paymentTermsDays}>
              <Input
                value={form.paymentTermsDays}
                onChange={(e) => set('paymentTermsDays', e.target.value)}
                inputMode="numeric"
              />
            </Field>
          </div>
        </Panel>

        <Panel title="Client portal" sub="What clients see when they open a proposal or invoice link.">
          <div className="form-grid">
            <Field label="Display name" optional hint={`Defaults to ${form.name || 'your studio name'}.`}>
              <Input
                value={form.portalDisplayName}
                onChange={(e) => set('portalDisplayName', e.target.value)}
                maxLength={120}
              />
            </Field>
            <div className="field">
              <span className="label" id="brand-label">
                Accent colour
              </span>
              <div className="swatches" role="radiogroup" aria-labelledby="brand-label">
                {(palette.data ?? [form.brandColor]).map((c) => (
                  <button
                    key={c}
                    type="button"
                    role="radio"
                    aria-checked={form.brandColor === c}
                    aria-label={SWATCH_NAMES[c] ?? c}
                    title={SWATCH_NAMES[c] ?? c}
                    className="swatch"
                    style={{ background: c }}
                    onClick={() => set('brandColor', c)}
                  />
                ))}
              </div>
              <span className="hint">Each colour keeps text readable on the portal (WCAG AA contrast).</span>
            </div>
            <Field label="Welcome message" optional className="span-2">
              <Textarea
                rows={2}
                value={form.portalIntro}
                onChange={(e) => set('portalIntro', e.target.value)}
                maxLength={600}
              />
            </Field>
            <Field
              label="Cancellation policy"
              optional
              className="span-2"
              hint="Shown under proposals before the client accepts."
            >
              <Textarea
                rows={3}
                value={form.cancellationPolicy}
                onChange={(e) => set('cancellationPolicy', e.target.value)}
                maxLength={2000}
              />
            </Field>
            <Field label="Default terms for new quotes" optional className="span-2">
              <Textarea
                rows={4}
                value={form.defaultTerms}
                onChange={(e) => set('defaultTerms', e.target.value)}
                maxLength={4000}
              />
            </Field>
          </div>
        </Panel>
      </fieldset>
      {!ro ? (
        <div className="save-bar">
          <FormError error={save.error} />
          {dirty ? <span className="small muted">Unsaved changes</span> : null}
          <Button disabled={!dirty || save.isPending} onClick={() => setForm(toForm(o))}>
            Discard
          </Button>
          <Button type="submit" variant="primary" busy={save.isPending} disabled={!dirty || invalid}>
            Save changes
          </Button>
        </div>
      ) : null}
    </form>
  );
}
