# ClientFlow

[![CI](https://github.com/Omar-Azhari/clientflow/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Omar-Azhari/clientflow/actions/workflows/ci.yml)

Client operations for photographers and small studios. One workflow, end to end: an enquiry comes in, becomes a quote, the client accepts it in a portal, it turns into a booking with deposit and balance invoices, the client pays, and the project is closed out with reports that reconcile.

![Today screen](docs/screenshots/1280x800/today.png)

## What it does

- **Enquiries** in a table or a kanban board (drag, keyboard, or a "Move to" select), with follow-ups, notes and a full history.
- **Quotes** with services, discounts, inclusive or exclusive tax and deposits. Totals are calculated on the server and saved with the rules that produced them. Sent quotes are versioned, and editing one creates a new version.
- **Client portal** behind a hashed, expiring, revocable link. Clients read the proposal, accept it with their name, see their booking and pay invoices. Works on a phone.
- **Bookings** on a week and month calendar, with conflict checks backed by a database constraint, so two people converting at the same moment cannot double-book a photographer or room. Reschedule and cancel keep an audit trail.
- **Invoices and payments.** Deposit and balance invoices, a payment simulator that can deliver duplicate, out-of-order and wrong-amount webhooks on demand, and a Stripe test-mode adapter. Paid status only ever comes from verified provider events or a recorded manual payment.
- **Automations.** A follow-up three days after a quote goes out, a reminder before an invoice is due and another a week before the shoot, all sent through an email outbox with retries. Rules can be edited per studio. A demo clock moves time forward to show them firing.
- **Reports** for conversion, booked, collected, outstanding and overdue, with a reconciliation check against the payments ledger and CSV export.
- **Teams and tenants.** Owner, staff and read-only roles. Every studio's data is isolated down to the foreign keys.

| Enquiry board                                                   | Quote builder                                                 |
| --------------------------------------------------------------- | ------------------------------------------------------------- |
| ![Enquiry board](docs/screenshots/1280x800/enquiries-board.png) | ![Quote builder](docs/screenshots/1280x800/quote-builder.png) |
| **Client portal (phone)**                                       | **Reports**                                                   |
| ![Client portal](docs/screenshots/390x844/portal.png)           | ![Reports](docs/screenshots/1280x800/reports.png)             |

## Stack

TypeScript throughout. Next.js 16 (App Router) and React 19 for the web app, NestJS 11 for the API, PostgreSQL 17 with Drizzle ORM, TanStack Query on the client. Background jobs run from a PostgreSQL table, so there is no Redis or message broker. Vitest for unit and integration tests, Playwright for end-to-end tests.

```
packages/shared   money, quote maths, state machines, CSV, shared API types
apps/api          NestJS API and background worker
apps/web          studio workspace and client portal
e2e               Playwright tests
```

## Running it locally

You need Node 22.12 or newer. PostgreSQL is optional: the repo can run a real PostgreSQL 17 server from npm, with no Docker or system install.

```bash
npm install
npm run db:start        # PostgreSQL on port 54320, data in .data/pg (leave it running)
npm run db:reset        # in a second terminal: migrate and load the demo data
npm run dev             # web on http://localhost:3000, API on http://localhost:4000
```

Already running PostgreSQL? Skip `db:start` and set `DATABASE_URL`. Everything works with no environment variables; `.env.example` lists the options.

Or run the whole stack in containers with `docker compose up --build` (see [docs/operations.md](docs/operations.md)).

### Demo accounts

All use the password `clientflow-demo`.

| Email                       | Role                                       |
| --------------------------- | ------------------------------------------ |
| `owner@northline.example`   | Owner of Northline Studio (Melbourne, AUD) |
| `staff@northline.example`   | Staff                                      |
| `viewer@northline.example`  | Read-only                                  |
| `owner@harbourpine.example` | Owner of a second studio (Auckland, NZD)   |

[docs/demo.md](docs/demo.md) walks through the full workflow in about ten minutes.

## Tests

```bash
npm test                # unit tests and API integration tests against a real database
npm run e2e             # Playwright: builds the web app and runs it against its own database
npm run lint
npm run typecheck
```

The integration tests start the real Nest application against PostgreSQL and cover the whole golden flow, concurrent acceptance and booking races, duplicate and out-of-order webhooks, tenant isolation, role checks, CSRF, portal token expiry and revocation, webhook replay, CSV escaping and job retry. The Playwright suite runs the golden flow in a browser, a permission denial, and a declined card followed by a successful payment.

## Documentation

- [Architecture](docs/architecture.md): how the pieces fit, the data model rules and the payment and job pipelines
- [Design decisions](docs/decisions.md): the main trade-offs and what was turned down
- [Security notes](docs/security.md): threat model and where each control is tested
- [Operations](docs/operations.md): deployment, monitoring and a runbook
- [Demo walkthrough](docs/demo.md)

## Limitations

- Payments run against the built-in simulator by default. The Stripe adapter supports test mode only and refuses live keys. There are no refunds.
- Email goes to an in-app outbox by default. SMTP is supported, and demo mode only delivers to `example.*` domains.
- Accepting a proposal records a typed name, time and content hash. It is not a legally verified electronic signature.
- Tax handling is a single rate per studio, inclusive or exclusive. It is not a tax compliance tool.
- No subscription billing, password reset email or two-factor sign-in.
- The Docker setup has not been built yet; see the note in the operations guide.

## License

[MIT](LICENSE)
