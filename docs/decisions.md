# Design decisions

Short records of the choices that shaped the codebase, with the alternatives that were turned down.

## 1. Modular monolith, not services

**Decision.** One NestJS codebase with feature modules (`crm`, `quoting`, `bookings`, `invoicing`, `payments`, `notifications`, ...) and two entry points: the HTTP API and the worker.

**Why.** The workflow is one long transaction chain. Converting a quote touches the quote, the enquiry, a booking, two invoices, reminders and the audit log, and it has to commit or fail as a unit. Separate services would turn that into a distributed transaction for no benefit at this size.

**Cost.** Module boundaries are a convention, not a network boundary. Services call each other directly.

## 2. PostgreSQL as the queue

**Decision.** Background work uses a `jobs` table claimed with `FOR UPDATE SKIP LOCKED`. No Redis, no broker.

**Why.** Jobs are written in the same transaction as the change that caused them, so the outbox problem disappears: an email cannot be sent for a quote that failed to save, and a saved quote cannot lose its email. One stateful dependency is easier to run and back up.

**Cost.** Throughput is bounded by the database. For a studio tool that sends tens of emails a day this is not a concern. If it ever were, the table can feed a broker instead of being one.

## 3. Drizzle with hand-written SQL where it matters

**Decision.** Drizzle ORM over node-postgres, with a hand-written migration for constraints the schema builder cannot express.

**Why.** Tenant predicates, row locks, `SKIP LOCKED` and the booking exclusion constraint all need to be visible in the code. Drizzle stays close to SQL and keeps types without hiding queries. With Prisma, most of those queries would have ended up as raw SQL anyway.

## 4. Integer minor units and stored rules

**Decision.** Money is `bigint` minor units. Every quote and invoice stores its totals and the rules used (tax rate in basis points, inclusive or exclusive, rounding mode, discount allocation).

**Why.** Floating point is wrong for money, and a total that cannot be re-derived later is a support problem. Storing the rules means an invoice from last year still explains itself after the studio changes its tax settings.

## 5. Two layers against double booking

**Decision.** An application-level overlap query plus a GiST exclusion constraint on `(organization_id, resource_id, tstzrange)` for active bookings.

**Why.** The query gives a readable message that names the clashing booking, resource and time. The constraint catches the race where two conversions pass the query at the same moment. The integration tests run that race and expect exactly one 201 and one 409.

## 6. Opaque sessions, not JWTs

**Decision.** A random session token in an `HttpOnly`, `SameSite=Lax` cookie, stored server-side as a SHA-256 hash. Synchronizer CSRF token plus an `Origin` check on unsafe requests.

**Why.** Sessions need to be revocable immediately (removing a team member must cut them off on the next request), and there is no third party that needs to verify tokens offline. JWTs would add key management and revocation lists for nothing.

## 7. Portal links as hashed bearer tokens

**Decision.** Client portal links carry a random token. Only its hash is stored, with an expiry and a revoked flag. Links are scoped to one project.

**Why.** Clients should not need an account to accept a proposal or pay a deposit. Hashing means a database leak does not leak working links. Expiry and revocation let a studio kill a forwarded link.

## 8. A payment simulator as the default provider

**Decision.** The default payment provider is a local simulator that sends signed webhooks through the same ingestion path as Stripe.

**Why.** The interesting failure modes (duplicate delivery, out-of-order events, wrong amounts, declines) are hard to trigger on demand with a real provider. The simulator makes them repeatable in tests and in a demo, and the Stripe adapter is proven against the same handler. Every simulated payment is labelled as simulated in the UI, the ledger and reports.

## 9. No UI component library

**Decision.** A small set of in-house components on CSS custom properties.

**Why.** The product needed a specific, quiet visual language and dense tables. Fighting a library's defaults would have cost more than the dozen components it replaces.
