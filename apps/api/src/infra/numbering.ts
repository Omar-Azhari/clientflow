import { sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/db.module';

/**
 * Allocate the next per-organisation document number. The UPDATE takes a row
 * lock on the organisation, so concurrent allocations serialise and never
 * collide; the (organization_id, number) unique constraints back this up.
 * Numbers are not reused: a rolled-back transaction leaves no gap because the
 * increment rolls back with it, and voided invoices keep their number.
 */
export async function allocateNumber(
  tx: DbOrTx,
  orgId: string,
  kind: 'quote' | 'invoice',
): Promise<{ number: number; reference: string }> {
  const result =
    kind === 'quote'
      ? await tx.execute<{ n: number; prefix: string }>(
          sql`update organizations set next_quote_number = next_quote_number + 1 where id = ${orgId}
              returning next_quote_number - 1 as n, quote_prefix as prefix`,
        )
      : await tx.execute<{ n: number; prefix: string }>(
          sql`update organizations set next_invoice_number = next_invoice_number + 1 where id = ${orgId}
              returning next_invoice_number - 1 as n, invoice_prefix as prefix`,
        );
  const row = result.rows[0];
  if (!row) throw new Error('Organisation not found while allocating a number');
  const number = Number(row.n);
  return { number, reference: `${row.prefix}${String(number).padStart(4, '0')}` };
}
