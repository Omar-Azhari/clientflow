import { formatBps, formatQuantity, type CalcRules } from '@clientflow/shared';
import type { Formatter } from '@/lib/format';

export interface ProposalStudio {
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  taxRegistration: string | null;
  brandColor: string;
}

export interface ProposalData {
  studio: ProposalStudio;
  clientName: string;
  reference: string;
  version: number | null;
  title: string;
  issuedAt: string | Date | null;
  expiresAt: string | Date | null;
  eventDate: string | null;
  venue: string | null;
  items: {
    description: string;
    details: string | null;
    quantityX100: number;
    unitLabel: string;
    unitPriceMinor: number;
    lineTotalMinor: number;
    taxable: boolean;
  }[];
  currency: string;
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  depositMinor: number;
  balanceMinor: number;
  depositDueDays: number;
  rules: Pick<CalcRules, 'taxLabel' | 'taxRateBps' | 'taxMode'> | null;
  notesToClient: string | null;
  terms: string | null;
  stamp?: { label: string; kind: 'paid' | 'void' | 'draft' } | null;
}

/**
 * The customer-facing proposal. Used in the builder preview, the client
 * portal and print, so the client sees exactly what the studio previewed.
 */
export function ProposalDocument({
  data,
  f,
  compact,
}: {
  data: ProposalData;
  f: Formatter;
  compact?: boolean;
}) {
  const r = data.rules;
  const taxLine = r
    ? r.taxMode === 'inclusive'
      ? `Includes ${r.taxLabel} (${formatBps(r.taxRateBps)})`
      : `${r.taxLabel} (${formatBps(r.taxRateBps)})`
    : 'Tax';
  const money = (m: number) => f.money(m, data.currency);
  return (
    <article
      className={`doc${compact ? ' compact' : ''}`}
      style={{ ['--brand' as string]: data.studio.brandColor }}
      aria-label={`Proposal ${data.reference}`}
    >
      {data.stamp ? <div className={`doc-stamp ${data.stamp.kind}`}>{data.stamp.label}</div> : null}
      <header className="doc-head">
        <div>
          <div className="doc-studio">{data.studio.name}</div>
          <div className="doc-studio-meta">
            {[
              data.studio.address,
              [data.studio.email, data.studio.phone].filter(Boolean).join(' · '),
              data.studio.taxRegistration,
            ]
              .filter(Boolean)
              .join('\n')}
          </div>
        </div>
        <div className="doc-kind">
          <div className="kind">Proposal</div>
          <div className="ref">
            {data.reference}
            {data.version ? ` · v${data.version}` : ''}
          </div>
        </div>
      </header>
      <div className="doc-parties">
        <div>
          <div className="k">Prepared for</div>
          <div>{data.clientName}</div>
        </div>
        <div>
          <div className="k">Event</div>
          <div>{data.eventDate ? f.calendarDate(data.eventDate) : 'Date to be confirmed'}</div>
          {data.venue ? <div className="muted">{data.venue}</div> : null}
        </div>
        <div>
          <div className="k">Valid until</div>
          <div>{data.expiresAt ? f.date(data.expiresAt) : 'Set when sent'}</div>
          {data.issuedAt ? <div className="muted">Issued {f.shortDate(data.issuedAt)}</div> : null}
        </div>
      </div>
      <h2 className="doc-title">{data.title || 'Untitled proposal'}</h2>
      {data.notesToClient ? <p className="doc-note">{data.notesToClient}</p> : null}
      <table className="doc-lines">
        <thead>
          <tr>
            <th scope="col">Item</th>
            <th scope="col" className="num hide-sm">
              Qty
            </th>
            <th scope="col" className="num hide-sm">
              Rate
            </th>
            <th scope="col" className="num">
              Amount
            </th>
          </tr>
        </thead>
        <tbody>
          {data.items.length ? (
            data.items.map((it, i) => (
              <tr key={i}>
                <td>
                  <div className="item">{it.description || 'Untitled item'}</div>
                  {it.details ? <div className="details">{it.details}</div> : null}
                  <div className="details qty-sm">
                    {formatQuantity(it.quantityX100)} × {money(it.unitPriceMinor)}
                  </div>
                  {!it.taxable && r && r.taxRateBps > 0 ? (
                    <div className="details">No {r.taxLabel}</div>
                  ) : null}
                </td>
                <td className="num hide-sm">
                  {formatQuantity(it.quantityX100)} <span className="muted">{it.unitLabel}</span>
                </td>
                <td className="num hide-sm">{money(it.unitPriceMinor)}</td>
                <td className="num">{money(it.lineTotalMinor)}</td>
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={4} className="muted">
                No items yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <dl className="doc-totals">
        {data.discountMinor > 0 ? (
          <>
            <dt>Subtotal</dt>
            <dd>{money(data.subtotalMinor)}</dd>
            <dt>Discount</dt>
            <dd>−{money(data.discountMinor)}</dd>
          </>
        ) : null}
        {r?.taxMode === 'exclusive' ? (
          <>
            <dt>{data.discountMinor > 0 ? 'Net' : 'Subtotal'}</dt>
            <dd>{money(data.subtotalMinor - data.discountMinor)}</dd>
          </>
        ) : null}
        <dt>{taxLine}</dt>
        <dd>{money(data.taxMinor)}</dd>
        <dt className="grand">Total</dt>
        <dd className="grand">{money(data.totalMinor)}</dd>
      </dl>
      {data.depositMinor > 0 && data.depositMinor < data.totalMinor ? (
        <section className="doc-schedule" aria-label="Payment schedule">
          <h3>Payment schedule</h3>
          <div className="line">
            <span>
              Deposit to secure the date, due{' '}
              {data.depositDueDays === 0
                ? 'on acceptance'
                : `within ${data.depositDueDays} days of acceptance`}
            </span>
            <span>{money(data.depositMinor)}</span>
          </div>
          <div className="line">
            <span>Balance, due before the event</span>
            <span>{money(data.balanceMinor)}</span>
          </div>
        </section>
      ) : null}
      {data.terms ? (
        <section className="doc-terms">
          <h3>Terms</h3>
          {data.terms}
        </section>
      ) : null}
      <footer className="doc-foot">
        <span>{data.studio.name}</span>
        <span>
          {data.reference}
          {data.version ? ` v${data.version}` : ''}
        </span>
      </footer>
    </article>
  );
}
