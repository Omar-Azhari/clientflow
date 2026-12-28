-- Hand-written constraints that drizzle-kit cannot express.

-- btree_gist lets a GiST exclusion constraint combine equality (resource_id)
-- with range overlap (tstzrange). Available on Amazon RDS, Cloud SQL, Azure,
-- Neon and Supabase; see docs/DEPLOYMENT.md.
CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint

-- A resource (photographer, studio room) can never hold two live bookings whose
-- time ranges overlap. '[)' makes back-to-back bookings (10:00–12:00, 12:00–14:00)
-- legal. Cancelled bookings release the slot. The application also checks first
-- (under a row lock on the resource) so users get a friendly conflict message;
-- this constraint is the last line of defence under concurrency.
ALTER TABLE "bookings"
  ADD CONSTRAINT "bookings_no_overlap"
  EXCLUDE USING gist (
    "organization_id" WITH =,
    "resource_id" WITH =,
    tstzrange("starts_at", "ends_at", '[)') WITH &&
  ) WHERE ("status" <> 'cancelled');--> statement-breakpoint

-- Well-formed currency codes and tax settings.
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_currency_format" CHECK ("currency" ~ '^[A-Z]{3}$');--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_currency_format" CHECK ("currency" ~ '^[A-Z]{3}$');--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_tax_rate_range" CHECK ("tax_rate_bps" BETWEEN 0 AND 10000);--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_tax_mode" CHECK ("tax_mode" IN ('exclusive', 'inclusive'));--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_rounding_mode" CHECK ("rounding_mode" IN ('half_up', 'half_even'));--> statement-breakpoint

-- Partial index for the worker's hot query: due pending jobs.
CREATE INDEX "jobs_pending_due_idx" ON "jobs" ("run_at") WHERE "status" = 'pending';
