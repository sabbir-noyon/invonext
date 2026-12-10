BEGIN;

ALTER TABLE "outbox_events"
  ADD COLUMN "generation" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "cycle_start_attempt" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "delivery_uncertain" BOOLEAN NOT NULL DEFAULT false,
  DROP CONSTRAINT "outbox_consistent_state";

-- An earlier incomplete ACK did not record whether delivery could be proven.
UPDATE "outbox_events" SET "delivery_uncertain" = true
WHERE "kind" = 'ACK' AND "attempts" > 0 AND "completed_at" IS NULL;

ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_consistent_state" CHECK (
  "generation" BETWEEN 0 AND 1
  AND (("generation" = 0 AND "cycle_start_attempt" = 0)
    OR ("generation" = 1 AND "cycle_start_attempt" BETWEEN 1 AND 5))
  AND "attempts" BETWEEN "cycle_start_attempt" AND "cycle_start_attempt" + 5
  AND num_nonnulls("completed_at", "failed_at") <= 1
  AND (("lease_until" IS NULL) = ("claim_token" IS NULL))
  AND (num_nonnulls("completed_at", "failed_at") = 0 OR "lease_until" IS NULL)
  AND (NOT "delivery_uncertain" OR ("kind" = 'ACK' AND "completed_at" IS NULL))
);

ALTER TABLE "integration_attempts"
  ADD COLUMN "generation" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "delivery_uncertain" BOOLEAN NOT NULL DEFAULT false,
  DROP CONSTRAINT "integration_attempt_state",
  ADD CONSTRAINT "integration_attempt_state" CHECK (
    (("generation" = 0 AND "number" BETWEEN 1 AND 5)
      OR ("generation" = 1 AND "number" BETWEEN 2 AND 10))
    AND "status" IN ('STARTED', 'SUCCEEDED', 'RETRY', 'FAILED')
  );

CREATE TABLE "integration_recoveries" (
  "id" UUID PRIMARY KEY,
  "organization_id" UUID NOT NULL,
  "connector_id" UUID NOT NULL,
  "outbox_event_id" UUID NOT NULL,
  "actor_user_id" UUID NOT NULL,
  "generation" INTEGER NOT NULL CHECK ("generation" = 1),
  "idempotency_key" VARCHAR(128) NOT NULL,
  "reason" VARCHAR(500) NOT NULL CHECK (length(btrim("reason")) > 0),
  "previous_error" VARCHAR(64) NOT NULL,
  "previous_failed_at" TIMESTAMPTZ(3) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ir_outbox_fkey" FOREIGN KEY ("organization_id", "connector_id", "outbox_event_id")
    REFERENCES "outbox_events"("organization_id", "connector_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ir_actor_fkey" FOREIGN KEY ("organization_id", "actor_user_id")
    REFERENCES "memberships"("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "ir_request_key" ON "integration_recoveries"("organization_id", "idempotency_key");
CREATE UNIQUE INDEX "ir_generation_key" ON "integration_recoveries"("outbox_event_id", "generation");
CREATE INDEX "ir_actor_idx" ON "integration_recoveries"("organization_id", "actor_user_id");
CREATE INDEX "outbox_org_id_idx" ON "outbox_events"("organization_id", "id");
CREATE INDEX "grl_inventory_idx" ON "goods_receipt_lines"("organization_id", "warehouse_id", "sku_id");
CREATE INDEX "sm_inventory_idx" ON "stock_movements"("organization_id", "warehouse_id", "sku_id");
CREATE INDEX "sa_inventory_idx" ON "stock_adjustments"("organization_id", "warehouse_id", "sku_id");

COMMIT;
