# Running ClientFlow

How to deploy it, what to watch, and what to do when something goes wrong.

## Processes

| Process | Command                                      | Notes                                                                    |
| ------- | -------------------------------------------- | ------------------------------------------------------------------------ |
| web     | `node apps/web/server.js` (standalone build) | Stateless. Proxies `/api/*` to the API.                                  |
| api     | `node apps/api/dist/main.js`                 | Stateless. Scale horizontally.                                           |
| worker  | `node apps/api/dist/worker.js`               | Runs jobs. Several can run at once; jobs are claimed with `SKIP LOCKED`. |
| migrate | `node apps/api/dist/cli/migrate.js`          | Run once per deploy, before the new API starts. Idempotent.              |

PostgreSQL 14 or newer with the `btree_gist`, `citext` and `pgcrypto` extensions. The first migration creates them, which needs a role allowed to create extensions (or create them ahead of time). They are available on the managed services I checked (RDS, Cloud SQL, Azure Database for PostgreSQL).

## Deploying

1. Build the images from the repository root:
   ```
   docker build -f apps/api/Dockerfile -t clientflow-api .
   docker build -f apps/web/Dockerfile --build-arg API_INTERNAL_URL=http://<api-host>:4000 -t clientflow-web .
   ```
   `API_INTERNAL_URL` is compiled into the web build, so the web image is built per environment.
2. Set the environment for the API and worker. Every variable is described in `.env.example`. For production at least:
   - `NODE_ENV=production`, `DATABASE_URL`, `APP_URL` (the public https URL), `API_INTERNAL_URL`
   - `DEMO_MODE=false` for anything holding real data
   - `COOKIE_SECURE=true` (the default in production) and `TRUST_PROXY=true` behind a load balancer
   - `SIMULATOR_WEBHOOK_SECRET` (required in production) and, for Stripe test mode, `PAYMENT_PROVIDER=stripe`, `STRIPE_SECRET_KEY=sk_test_...`, `STRIPE_WEBHOOK_SECRET`
   - `EMAIL_PROVIDER=smtp` and `SMTP_URL` to send real mail
3. Run `migrate`, then start `api`, `worker` and `web`. Point the load balancer at `web`.
4. For Stripe, add a webhook endpoint at `https://<app>/api/webhooks/stripe` for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed` and `checkout.session.expired`.

`docker compose up --build` runs the whole stack locally with Mailpit for email. The Dockerfiles and compose file have not been built yet (Docker was not available on the development machine). The application builds they wrap are the same `npm run build` steps that CI runs, but treat the container setup as untested until it has been built once.

## Health and monitoring

- `GET /api/health/live` returns 200 while the process is up.
- `GET /api/health/ready` returns 200 when the database answers, 503 otherwise. Use it for load balancer checks.
- Logs are JSON (pino) with a request id on every line. The id is returned as `x-request-id` and shown in error responses, so a user's error message can be matched to a log line.
- Settings > System (owners only) shows the job queue: pending, failed and dead jobs with their last error, and recent webhook events with delivery counts.

Worth alerting on: dead jobs, a growing pending queue, readiness failures, and webhook events stuck in `received`.

## Runbook

**Emails are not going out.**
Check Settings > System for failed `email.send` jobs and read the last error. With `EMAIL_PROVIDER=preview`, nothing is ever sent by design; messages are under Automations > Outbox. In demo mode, mail to domains outside `EMAIL_ALLOWED_DOMAINS` is blocked on purpose. Fix the cause, then retry the dead jobs from the same page.

**A client paid but the invoice still shows unpaid.**
Look at the invoice's payment attempts. If one is marked "needs review", the provider reported an amount or currency that did not match the checkout. The invoice is deliberately left unpaid. Confirm the payment with the provider, then record it manually on the invoice with the provider reference. If the attempt is still pending, check Settings > System for a webhook event stuck in processing or a dead `webhook.process` job.

**Two bookings at the same time.**
Should be impossible: the database exclusion constraint rejects overlapping active bookings for one resource. If it happens, check whether the bookings are on different resources (for example a photographer and a room), which is allowed.

**Jobs are piling up.**
Make sure at least one worker is running and can reach the database. Jobs that time out are retried with backoff. A job that keeps failing goes dead after its maximum attempts and stops blocking the rest.

**A portal link was forwarded to the wrong person.**
Open the enquiry and revoke its portal links, then send a new one. Revoked links show a "link revoked" page.

**Restoring from backup.**
All state is in PostgreSQL. Restore the database, run `migrate` (a no-op if the schema matches), and start the processes. Jobs that were pending at backup time will run again, so check the outbox afterwards for duplicate reminders.

## Data and privacy

- Client data lives in one database. There is no analytics or third-party tracking in the app.
- Clients are archived rather than deleted, because their invoices and payments must be kept. Their details can be edited to remove personal data.
- Session rows are purged hourly after expiry by the worker.
