import { formatBps, formatQuantity, type InvoiceDetail } from '@clientflow/shared';
import type { Formatter } from '@/lib/format';

/** Printable invoice. Totals are the stored snapshot, never recomputed here. */
export function InvoiceDocument({ invoice, f }: { invoice: InvoiceDetail; f: Formatter }) {
  const o = invoice.organization;
  const money = (m: number) => f.money(m, invoice.currency);
  const rules = invoice.rules as {
    taxLabel?: string;
    taxRateBps?: number;
    taxMode?: 'inclusive' | 'exclusive';
  };
  const taxLabel = rules.taxLabel ?? 'Tax';
  const taxLine =
    rules.taxMode === 'inclusive'
      ? `Includes ${taxLabel}${rules.taxRateBps !== undefined ? ` (${formatBps(rules.taxRateBps)})` : ''}`
      : `${taxLabel}${rules.taxRateBps !== undefined ? ` (${formatBps(rules.taxRateBps)})` : ''}`;
  const kind =
    invoice.kind === 'deposit'
      ? 'Deposit invoice'
      : invoice.kind === 'balance'
        ? 'Balance invoice'
        : 'Invoice';
  const stamp =
    invoice.status === 'paid'
      ? { label: 'Paid', kind: 'paid' }
      : invoice.status === 'void'
        ? { label: 'Void', kind: 'void' }
        : invoice.status === 'draft'
          ? { label: 'Draft', kind: 'draft' }
          : null;
  return (
    <article
      className="doc"
      style={{ ['--brand' as string]: o.brandColor }}
      aria-label={`${kind} ${invoice.reference}`}
    >
      {stamp ? <div className={`doc-stamp ${stamp.kind}`}>{stamp.label}</div> : null}
      <header className="doc-head">
        <div>
          <div className="doc-studio">{o.name}</div>
          <div className="doc-studio-meta">
            {[o.address, [o.email, o.phone].filter(Boolean).join(' · '), o.taxRegistration]
              .filter(Boolean)
              .join('\n')}
          </div>
        </div>
        <div className="doc-kind">
          <div className="kind">{kind}</div>
          <div className="ref">{invoice.reference}</div>
        </div>
      </header>
      <div className="doc-parties">
        <div>
          <div className="k">Bill to</div>
          <div>{invoice.clientDetail.name}</div>
          {invoice.clientDetail.email ? <div className="muted">{invoice.clientDetail.email}</div> : null}
        </div>
        <div>
          <div className="k">Issued</div>
          <div>{invoice.issuedAt ? f.date(invoice.issuedAt) : 'Not issued'}</div>
          {invoice.booking ? <div className="muted">For {f.date(invoice.booking.startsAt)}</div> : null}
        </div>
        <div>
          <div className="k">Due</div>
          <div>{invoice.dueAt ? f.date(invoice.dueAt) : 'On receipt'}</div>
          {invoice.quote ? <div className="muted">Quote {invoice.quote.reference}</div> : null}
        </div>
      </div>
      <h2 className="doc-title">{invoice.title}</h2>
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
          {invoice.items.map((it) => (
            <tr key={it.id}>
              <td>
                <div className="item">{it.description}</div>
                <div className="details qty-sm">
                  {formatQuantity(it.quantityX100)} × {money(it.unitPriceMinor)}
                </div>
              </td>
              <td className="num hide-sm">{formatQuantity(it.quantityX100)}</td>
              <td className="num hide-sm">{money(it.unitPriceMinor)}</td>
              <td className="num">{money(it.lineTotalMinor)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="doc-totals">
        {invoice.discountMinor > 0 ? (
          <>
            <dt>Subtotal</dt>
            <dd>{money(invoice.subtotalMinor)}</dd>
            <dt>Discount</dt>
            <dd>−{money(invoice.discountMinor)}</dd>
          </>
        ) : null}
        <dt>{taxLine}</dt>
        <dd>{money(invoice.taxMinor)}</dd>
        <dt className="grand">Total</dt>
        <dd className="grand">{money(invoice.totalMinor)}</dd>
        {invoice.amountPaidMinor > 0 ? (
          <>
            <dt>Paid</dt>
            <dd>−{money(invoice.amountPaidMinor)}</dd>
            <dt className="grand">Amount due</dt>
            <dd className="grand">{money(invoice.outstandingMinor)}</dd>
          </>
        ) : null}
      </dl>
      {invoice.notes ? (
        <section className="doc-terms">
          <h3>Notes</h3>
          {invoice.notes}
        </section>
      ) : null}
      <footer className="doc-foot">
        <span>{o.name}</span>
        <span>{invoice.reference}</span>
      </footer>
    </article>
  );
}
