'use client';

import {
  CalculationError,
  calculateDocument,
  formatBps,
  formatQuantity,
  parseQuantity,
  type CalcResult,
  type QuoteDetail,
  type ServiceItem,
} from '@clientflow/shared';
import { useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Input, MoneyInput, Select, Textarea } from '@/components/ui/field';
import { Menu, MenuItem, MenuSeparator } from '@/components/ui/menu';
import { api } from '@/lib/api';
import { K } from '@/lib/mutations';
import { useSession } from '@/lib/session';

export interface EditorLine {
  key: string;
  serviceId: string | null;
  description: string;
  details: string;
  quantityText: string;
  unitLabel: string;
  unitPriceMinor: number | null;
  taxable: boolean;
}

export interface EditorState {
  title: string;
  lines: EditorLine[];
  discountType: 'none' | 'percent' | 'fixed';
  discountPercent: string;
  discountFixedMinor: number | null;
  depositType: 'none' | 'percent' | 'fixed';
  depositPercent: string;
  depositFixedMinor: number | null;
  depositDueDays: string;
  expiresOn: string;
  notesToClient: string;
  terms: string;
}

let keySeq = 0;
const nextKey = () => `l${++keySeq}`;

const pctText = (bps: number) => String(bps / 100);
const pctBps = (text: string): number | null => {
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text.trim())) return null;
  const v = Math.round(Number(text) * 100);
  return v >= 0 && v <= 10000 ? v : null;
};

export function stateFromQuote(q: QuoteDetail, zone: string): EditorState {
  const v = q.version;
  const expires = v.expiresAt ? new Date(v.expiresAt) : null;
  return {
    title: q.title,
    lines: v.items.map((it) => ({
      key: nextKey(),
      serviceId: it.serviceId,
      description: it.description,
      details: it.details ?? '',
      quantityText: formatQuantity(it.quantityX100),
      unitLabel: it.unitLabel,
      unitPriceMinor: it.unitPriceMinor,
      taxable: it.taxable,
    })),
    discountType: v.discountType,
    discountPercent: v.discountType === 'percent' ? pctText(v.discountValue) : '',
    discountFixedMinor: v.discountType === 'fixed' ? v.discountValue : null,
    depositType: v.depositType,
    depositPercent: v.depositType === 'percent' ? pctText(v.depositValue) : '30',
    depositFixedMinor: v.depositType === 'fixed' ? v.depositValue : null,
    depositDueDays: String(v.depositDueDays),
    expiresOn: expires
      ? new Intl.DateTimeFormat('en-CA', {
          timeZone: zone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(expires)
      : '',
    notesToClient: v.notesToClient ?? '',
    terms: v.terms ?? '',
  };
}

export interface Built {
  /** Request body for PUT /quotes/:id/draft, or null with the problems that block saving. */
  body: Record<string, unknown> | null;
  problems: Record<string, string>;
  calc: CalcResult | null;
  calcError: string | null;
  items: {
    description: string;
    details: string | null;
    quantityX100: number;
    unitLabel: string;
    unitPriceMinor: number;
    taxable: boolean;
    serviceId: string | null;
  }[];
}

/** Validate the editor and compute totals with the same engine the API uses. */
export function buildDraft(
  s: EditorState,
  org: {
    taxLabel: string;
    taxRateBps: number;
    taxMode: 'inclusive' | 'exclusive';
    roundingMode: 'half_up' | 'half_even';
  },
): Built {
  const problems: Record<string, string> = {};
  if (!s.title.trim()) problems.title = 'Give the proposal a title.';
  const items = s.lines.map((l, i) => {
    const qty = parseQuantity(l.quantityText);
    if (!l.description.trim()) problems[`line-${l.key}-description`] = `Line ${i + 1}: add a description.`;
    if (qty === null)
      problems[`line-${l.key}-qty`] =
        `Line ${i + 1}: quantity must be a positive number with up to 2 decimals.`;
    if (l.unitPriceMinor === null) problems[`line-${l.key}-price`] = `Line ${i + 1}: enter a price.`;
    return {
      serviceId: l.serviceId,
      description: l.description.trim(),
      details: l.details.trim() || null,
      quantityX100: qty ?? 0,
      unitLabel: l.unitLabel.trim() || 'item',
      unitPriceMinor: l.unitPriceMinor ?? 0,
      taxable: l.taxable,
    };
  });
  const discountBps = s.discountType === 'percent' ? pctBps(s.discountPercent) : 0;
  if (s.discountType === 'percent' && discountBps === null)
    problems.discount = 'Discount must be a percentage between 0 and 100.';
  if (s.discountType === 'fixed' && s.discountFixedMinor === null)
    problems.discount = 'Enter a discount amount.';
  const depositBps = s.depositType === 'percent' ? pctBps(s.depositPercent) : 0;
  if (s.depositType === 'percent' && depositBps === null)
    problems.deposit = 'Deposit must be a percentage between 0 and 100.';
  if (s.depositType === 'fixed' && s.depositFixedMinor === null) problems.deposit = 'Enter a deposit amount.';
  const dueDays = /^\d{1,2}$/.test(s.depositDueDays) ? Number(s.depositDueDays) : null;
  if (dueDays === null || dueDays > 90) problems.depositDueDays = 'Use a number of days from 0 to 90.';

  let calc: CalcResult | null = null;
  let calcError: string | null = null;
  try {
    calc = calculateDocument({
      lines: items,
      discount:
        s.discountType === 'percent'
          ? { type: 'percent', bps: discountBps ?? 0 }
          : s.discountType === 'fixed'
            ? { type: 'fixed', amountMinor: s.discountFixedMinor ?? 0 }
            : { type: 'none' },
      deposit:
        s.depositType === 'percent'
          ? { type: 'percent', bps: depositBps ?? 0 }
          : s.depositType === 'fixed'
            ? { type: 'fixed', amountMinor: s.depositFixedMinor ?? 0 }
            : { type: 'none' },
      tax: { label: org.taxLabel, rateBps: org.taxRateBps, mode: org.taxMode },
      rounding: org.roundingMode,
    });
  } catch (err) {
    calcError = err instanceof CalculationError ? err.message : 'These amounts cannot be calculated.';
  }
  if (calcError) problems.calc = calcError;
  const body = Object.keys(problems).length
    ? null
    : {
        title: s.title.trim(),
        items,
        discountType: s.discountType,
        discountValue:
          s.discountType === 'percent' ? discountBps : s.discountType === 'fixed' ? s.discountFixedMinor : 0,
        depositType: s.depositType,
        depositValue:
          s.depositType === 'percent' ? depositBps : s.depositType === 'fixed' ? s.depositFixedMinor : 0,
        depositDueDays: dueDays,
        expiresOn: s.expiresOn || null,
        notesToClient: s.notesToClient.trim() || null,
        terms: s.terms.trim() || null,
      };
  return { body, problems, calc, calcError, items };
}

export function QuoteEditor({
  state,
  onChange,
  built,
  disabled,
}: {
  state: EditorState;
  onChange: (s: EditorState) => void;
  built: Built;
  disabled?: boolean;
}) {
  const { org, f } = useSession();
  const services = useQuery({
    queryKey: K.settings('services'),
    queryFn: () => api<ServiceItem[]>('/settings/services'),
  });
  const [showProblems] = useState(true);
  const set = (p: Partial<EditorState>) => onChange({ ...state, ...p });
  const setLine = (key: string, p: Partial<EditorLine>) =>
    set({ lines: state.lines.map((l) => (l.key === key ? { ...l, ...p } : l)) });
  const addService = (s: ServiceItem | null) =>
    set({
      lines: [
        ...state.lines,
        s
          ? {
              key: nextKey(),
              serviceId: s.id,
              description: s.name,
              details: s.inclusions.length ? s.inclusions.join('\n') : (s.description ?? ''),
              quantityText: formatQuantity(s.defaultQuantityX100),
              unitLabel: s.unitLabel,
              unitPriceMinor: s.unitPriceMinor,
              taxable: s.taxable,
            }
          : {
              key: nextKey(),
              serviceId: null,
              description: '',
              details: '',
              quantityText: '1',
              unitLabel: 'item',
              unitPriceMinor: null,
              taxable: true,
            },
      ],
    });
  const p = built.problems;
  const lineTotals = built.calc?.lines ?? [];

  return (
    <fieldset className="fieldset stack-l" disabled={disabled}>
      <Field label="Title" error={showProblems ? p.title : null}>
        <Input value={state.title} onChange={(e) => set({ title: e.target.value })} maxLength={160} />
      </Field>

      <section className="panel" aria-labelledby="lines-h">
        <header className="panel-head">
          <h3 id="lines-h">Items</h3>
          <Menu
            trigger={(t) => (
              <Button size="small" icon={<Plus />} {...t}>
                Add item
              </Button>
            )}
          >
            {(close) => (
              <>
                <div className="menu-label">From your services</div>
                {(services.data ?? [])
                  .filter((s) => s.active)
                  .map((s) => (
                    <MenuItem key={s.id} onSelect={() => (close(), addService(s))}>
                      <span className="grow">{s.name}</span>
                      <span className="muted small tnum">{f.money(s.unitPriceMinor)}</span>
                    </MenuItem>
                  ))}
                <MenuSeparator />
                <MenuItem icon={<Plus />} onSelect={() => (close(), addService(null))}>
                  Custom line
                </MenuItem>
              </>
            )}
          </Menu>
        </header>
        {state.lines.length ? (
          <div style={{ overflowX: 'auto' }}>
            <table className="table line-table">
              <thead>
                <tr>
                  <th scope="col">Description</th>
                  <th scope="col" style={{ width: 76 }}>
                    Qty
                  </th>
                  <th scope="col" style={{ width: 100 }}>
                    Unit
                  </th>
                  <th scope="col" style={{ width: 112 }}>
                    Price
                  </th>
                  <th scope="col" style={{ width: 48 }} title={`${org.taxLabel} applies`}>
                    {org.taxLabel}
                  </th>
                  <th scope="col" className="num" style={{ width: 100 }}>
                    Amount
                  </th>
                  <th scope="col" style={{ width: 40 }}>
                    <span className="visually-hidden">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {state.lines.map((l, i) => (
                  <tr key={l.key}>
                    <td className="desc-cell">
                      <Input
                        aria-label={`Line ${i + 1} description`}
                        value={l.description}
                        onChange={(e) => setLine(l.key, { description: e.target.value })}
                        aria-invalid={Boolean(p[`line-${l.key}-description`]) || undefined}
                        maxLength={300}
                      />
                      <Textarea
                        className="details"
                        aria-label={`Line ${i + 1} details shown to the client`}
                        placeholder="Details shown to the client (optional)"
                        value={l.details}
                        onChange={(e) => setLine(l.key, { details: e.target.value })}
                        rows={Math.min(5, Math.max(1, l.details.split('\n').length))}
                        maxLength={2000}
                      />
                    </td>
                    <td>
                      <Input
                        className="num"
                        inputMode="decimal"
                        aria-label={`Line ${i + 1} quantity`}
                        value={l.quantityText}
                        onChange={(e) => setLine(l.key, { quantityText: e.target.value })}
                        aria-invalid={Boolean(p[`line-${l.key}-qty`]) || undefined}
                      />
                    </td>
                    <td>
                      <Input
                        aria-label={`Line ${i + 1} unit`}
                        value={l.unitLabel}
                        onChange={(e) => setLine(l.key, { unitLabel: e.target.value })}
                        maxLength={20}
                      />
                    </td>
                    <td>
                      <MoneyInput
                        aria-label={`Line ${i + 1} unit price in ${org.currency}`}
                        value={l.unitPriceMinor}
                        onChange={(v) => setLine(l.key, { unitPriceMinor: v })}
                        currency={org.currency}
                        invalid={Boolean(p[`line-${l.key}-price`])}
                      />
                    </td>
                    <td style={{ textAlign: 'center', paddingTop: 14 }}>
                      <input
                        type="checkbox"
                        aria-label={`Line ${i + 1} is subject to ${org.taxLabel}`}
                        checked={l.taxable}
                        onChange={(e) => setLine(l.key, { taxable: e.target.checked })}
                        style={{ accentColor: 'var(--accent)', width: 16, height: 16 }}
                      />
                    </td>
                    <td className="num" style={{ paddingTop: 14 }}>
                      {lineTotals[i] ? f.money(lineTotals[i].lineTotalMinor) : '—'}
                    </td>
                    <td>
                      <Button
                        size="small"
                        variant="ghost"
                        icon={<Trash2 />}
                        label={`Remove line ${i + 1}`}
                        onClick={() => set({ lines: state.lines.filter((x) => x.key !== l.key) })}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty-inline">
            No items yet. Add a package or service from your catalogue, or a custom line.
          </p>
        )}
        {Object.entries(p).some(([k]) => k.startsWith('line-')) ? (
          <div className="panel-foot">
            <ul className="stack-s" style={{ color: 'var(--brick)' }}>
              {Object.entries(p)
                .filter(([k]) => k.startsWith('line-'))
                .map(([k, v]) => (
                  <li key={k}>{v}</li>
                ))}
            </ul>
          </div>
        ) : null}
      </section>

      <div className="form-grid">
        <Field label="Discount" error={p.discount}>
          <div className="row">
            <Select
              value={state.discountType}
              onChange={(e) => set({ discountType: e.target.value as EditorState['discountType'] })}
              style={{ width: 130 }}
              aria-label="Discount type"
            >
              <option value="none">None</option>
              <option value="percent">Percent</option>
              <option value="fixed">Amount</option>
            </Select>
            {state.discountType === 'percent' ? (
              <div className="input-affix" style={{ width: 120 }}>
                <input
                  className="input num"
                  inputMode="decimal"
                  aria-label="Discount percent"
                  value={state.discountPercent}
                  onChange={(e) => set({ discountPercent: e.target.value })}
                />
                <span className="affix">%</span>
              </div>
            ) : state.discountType === 'fixed' ? (
              <MoneyInput
                aria-label={`Discount amount in ${org.currency}`}
                value={state.discountFixedMinor}
                onChange={(v) => set({ discountFixedMinor: v })}
                currency={org.currency}
              />
            ) : null}
          </div>
        </Field>
        <Field
          label="Deposit"
          error={p.deposit}
          hint={
            state.depositType !== 'none' && built.calc
              ? `${f.money(built.calc.depositMinor)} now, ${f.money(built.calc.balanceMinor)} before the event`
              : undefined
          }
        >
          <div className="row">
            <Select
              value={state.depositType}
              onChange={(e) => set({ depositType: e.target.value as EditorState['depositType'] })}
              style={{ width: 130 }}
              aria-label="Deposit type"
            >
              <option value="none">No deposit</option>
              <option value="percent">Percent</option>
              <option value="fixed">Amount</option>
            </Select>
            {state.depositType === 'percent' ? (
              <div className="input-affix" style={{ width: 120 }}>
                <input
                  className="input num"
                  inputMode="decimal"
                  aria-label="Deposit percent"
                  value={state.depositPercent}
                  onChange={(e) => set({ depositPercent: e.target.value })}
                />
                <span className="affix">%</span>
              </div>
            ) : state.depositType === 'fixed' ? (
              <MoneyInput
                aria-label={`Deposit amount in ${org.currency}`}
                value={state.depositFixedMinor}
                onChange={(v) => set({ depositFixedMinor: v })}
                currency={org.currency}
              />
            ) : null}
          </div>
        </Field>
        <Field label="Deposit due" error={p.depositDueDays} hint="Days after the client accepts.">
          <div className="input-affix" style={{ width: 140 }}>
            <input
              className="input num"
              inputMode="numeric"
              value={state.depositDueDays}
              onChange={(e) => set({ depositDueDays: e.target.value })}
              aria-label="Deposit due days"
            />
            <span className="affix">days</span>
          </div>
        </Field>
        <Field label="Valid until" hint="The client can accept until the end of this day, studio time.">
          <Input type="date" value={state.expiresOn} onChange={(e) => set({ expiresOn: e.target.value })} />
        </Field>
        <Field label="Note to the client" optional className="span-2">
          <Textarea
            rows={3}
            value={state.notesToClient}
            onChange={(e) => set({ notesToClient: e.target.value })}
            maxLength={4000}
          />
        </Field>
        <Field label="Terms" optional className="span-2" hint="Defaults come from Settings → Studio.">
          <Textarea
            rows={5}
            value={state.terms}
            onChange={(e) => set({ terms: e.target.value })}
            maxLength={8000}
          />
        </Field>
      </div>

      <section className="panel" aria-label="Totals">
        <div className="panel-body">
          {built.calc ? (
            <dl className="totals">
              <dt>Subtotal</dt>
              <dd>{f.money(built.calc.subtotalMinor)}</dd>
              {built.calc.discountMinor ? (
                <>
                  <dt>Discount</dt>
                  <dd>−{f.money(built.calc.discountMinor)}</dd>
                </>
              ) : null}
              <dt>
                {org.taxMode === 'inclusive' ? `Includes ${org.taxLabel}` : org.taxLabel} (
                {formatBps(org.taxRateBps)})
              </dt>
              <dd>{f.money(built.calc.taxMinor)}</dd>
              <dt className="grand">Total</dt>
              <dd className="grand">{f.money(built.calc.totalMinor)}</dd>
              {built.calc.depositMinor ? (
                <>
                  <dt>Deposit</dt>
                  <dd>{f.money(built.calc.depositMinor)}</dd>
                  <dt>Balance</dt>
                  <dd>{f.money(built.calc.balanceMinor)}</dd>
                </>
              ) : null}
            </dl>
          ) : (
            <p className="form-error">{built.calcError}</p>
          )}
          <p className="xsmall muted" style={{ marginTop: 12 }}>
            Totals are previewed here with the same rules the server uses. The server recalculates and stores
            them when you save; tax is {org.taxMode} at {formatBps(org.taxRateBps)}, rounded{' '}
            {org.roundingMode === 'half_even' ? 'half to even' : 'half up'} on the document total.
          </p>
        </div>
      </section>
    </fieldset>
  );
}
