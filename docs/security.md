# Security notes

A threat model for ClientFlow and how each threat is handled. This describes what the code does and what the tests check. It is not an audit, and no penetration test has been run.

## Assets

- Client personal data: names, emails, phone numbers, event details.
- Money state: invoices, payment records, the paid amount on each invoice.
- Studio accounts and sessions.
- Portal links, which act as bearer credentials for one project.

## Actors

- A signed-in member of one studio trying to read or change another studio's data.
- A member with a lower role (staff, read-only) trying to do owner things.
- Anyone on the internet with a guessed or leaked portal link.
- Anyone able to send HTTP requests to the webhook endpoint.
- A malicious site the user visits while signed in (CSRF).

## Threats and controls

| Threat                                | Control                                                                                                                                                                                   | Tested in                                                                             |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Cross-tenant reads and writes (IDOR)  | Every query filters by the session's organisation. Composite foreign keys `(organization_id, id)` stop cross-tenant references in the database. Foreign ids return 404.                   | `security.test.ts`: reads, writes, lists, CSV export and audit log across two studios |
| Role escalation                       | Role guard on every controller route. Owner-only for settings, team, services and the demo clock. Read-only members cannot write anything.                                                | `security.test.ts`, `permissions.spec.ts`                                             |
| Removed member keeps access           | Membership is checked on every request, not cached in the session.                                                                                                                        | `security.test.ts`                                                                    |
| CSRF                                  | Session-bound token in `x-csrf-token` on every unsafe request, plus an `Origin` check against the app URL. Unauthenticated unsafe routes require a custom header. `SameSite=Lax` cookies. | `security.test.ts`                                                                    |
| Session theft from the database       | Only SHA-256 hashes of session tokens are stored. Passwords use argon2id.                                                                                                                 | `security.test.ts`                                                                    |
| Account enumeration                   | Sign-in returns the same message for an unknown email and a wrong password. Rate limiting on the API.                                                                                     | `security.test.ts`                                                                    |
| Leaked or guessed portal link         | 256-bit random tokens, stored hashed, with expiry and revocation. A link only opens its own project.                                                                                      | `security.test.ts`                                                                    |
| Forged payment events                 | Webhook signature verified over the raw body. Stripe uses its signature scheme, the simulator uses HMAC-SHA256 with a timestamp.                                                          | `security.test.ts`                                                                    |
| Replayed payment events               | Signed timestamps outside a five-minute window are rejected. Events are unique per `(provider, event_id)`, and payments are unique per attempt and per provider payment id.               | `security.test.ts`, `golden-flow.test.ts`                                             |
| Client marking its own invoice paid   | Paid state is derived from the payments ledger only. Request DTOs reject unknown fields such as `status` or `amountPaidMinor`.                                                            | `security.test.ts`                                                                    |
| Amount tampering at checkout          | The checkout amount is computed on the server from the outstanding balance. A provider event with a different amount or currency is held for review and does not mark the invoice paid.   | `recovery.test.ts`                                                                    |
| CSV formula injection                 | Cells starting with `=`, `+`, `-`, `@`, tab or carriage return are prefixed with `'` and every cell is quoted.                                                                            | `csv.test.ts`, `security.test.ts`                                                     |
| Secrets in logs                       | pino redacts cookies, authorization and CSRF headers, passwords and tokens. Portal tokens in URLs are masked before logging.                                                              | `security.test.ts`                                                                    |
| Clickjacking, sniffing, mixed content | Content Security Policy, `frame-ancestors 'none'`, `X-Frame-Options`, `nosniff`, a strict referrer policy.                                                                                | Manual check of response headers                                                      |
| Live payments by mistake              | The API refuses to start with a Stripe key that is not a test key.                                                                                                                        | `config.ts`                                                                           |
| Demo tools in production              | The demo clock and simulator controls exist only with `DEMO_MODE=true`, which defaults to off in production and logs a warning when forced on.                                            | Manual                                                                                |

## Known gaps

- No multi-factor authentication and no password reset email flow.
- No per-account lockout beyond the global rate limit.
- Acceptance captures a typed name, a timestamp and a content hash. It is a record of agreement for a demo, not a verified electronic signature.
- File uploads are not supported, so there is no malware scanning.
- The Docker images have not been scanned for vulnerabilities.
