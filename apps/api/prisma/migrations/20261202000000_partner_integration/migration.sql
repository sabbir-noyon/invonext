BEGIN;

-- CreateEnum
CREATE TYPE "inbound_status" AS ENUM ('PENDING', 'RESERVED', 'INSUFFICIENT_STOCK', 'REJECTED');

-- CreateEnum
CREATE TYPE "outbox_kind" AS ENUM ('PROCESS', 'ACK');

-- AlterTable
ALTER TABLE "audit_records" ADD COLUMN     "actor_connector_id" UUID,
ALTER COLUMN "actor_user_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "sales_order_events" ADD COLUMN     "actor_connector_id" UUID,
ALTER COLUMN "actor_user_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "integration_connectors" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "secret_box" VARCHAR(256) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_connectors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "external_sku_references" (
    "organization_id" UUID NOT NULL,
    "connector_id" UUID NOT NULL,
    "external_sku" VARCHAR(100) NOT NULL,
    "sku_id" UUID NOT NULL,

    CONSTRAINT "external_sku_references_pkey" PRIMARY KEY ("organization_id","connector_id","external_sku")
);

-- CreateTable
CREATE TABLE "inbound_events" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "connector_id" UUID NOT NULL,
    "external_event_id" VARCHAR(100) NOT NULL,
    "external_order_id" VARCHAR(100) NOT NULL,
    "fingerprint" CHAR(64) NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "inbound_status" NOT NULL DEFAULT 'PENDING',
    "outcome_code" VARCHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(3),

    CONSTRAINT "inbound_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "external_order_references" (
    "organization_id" UUID NOT NULL,
    "connector_id" UUID NOT NULL,
    "external_order_id" VARCHAR(100) NOT NULL,
    "sales_order_id" UUID,
    "inbound_event_id" UUID NOT NULL,

    CONSTRAINT "external_order_references_pkey" PRIMARY KEY ("organization_id","connector_id","external_order_id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "connector_id" UUID NOT NULL,
    "inbound_event_id" UUID NOT NULL,
    "kind" "outbox_kind" NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "available_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lease_until" TIMESTAMPTZ(3),
    "claim_token" UUID,
    "completed_at" TIMESTAMPTZ(3),
    "failed_at" TIMESTAMPTZ(3),
    "last_error" VARCHAR(64),

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_attempts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "connector_id" UUID NOT NULL,
    "outbox_event_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "status" VARCHAR(32) NOT NULL,
    "code" VARCHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "integration_connectors_organization_id_warehouse_id_idx" ON "integration_connectors"("organization_id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "integration_connectors_organization_id_id_key" ON "integration_connectors"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "integration_connectors_organization_id_name_key" ON "integration_connectors"("organization_id", "name");

-- CreateIndex
CREATE INDEX "external_sku_references_organization_id_sku_id_idx" ON "external_sku_references"("organization_id", "sku_id");

-- CreateIndex
CREATE INDEX "inbound_events_organization_id_created_at_id_idx" ON "inbound_events"("organization_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "inbound_events_organization_id_status_created_at_id_idx" ON "inbound_events"("organization_id", "status", "created_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "inbound_events_organization_id_connector_id_external_event__key" ON "inbound_events"("organization_id", "connector_id", "external_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "inbound_events_organization_id_connector_id_id_key" ON "inbound_events"("organization_id", "connector_id", "id");

-- CreateIndex
CREATE INDEX "external_order_references_organization_id_connector_id_inbo_idx" ON "external_order_references"("organization_id", "connector_id", "inbound_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "external_order_references_organization_id_sales_order_id_key" ON "external_order_references"("organization_id", "sales_order_id");

-- CreateIndex
CREATE INDEX "outbox_events_available_at_id_idx" ON "outbox_events"("available_at", "id");

-- CreateIndex
CREATE INDEX "outbox_events_organization_id_connector_id_inbound_event_id_idx" ON "outbox_events"("organization_id", "connector_id", "inbound_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_inbound_event_id_kind_key" ON "outbox_events"("inbound_event_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_organization_id_connector_id_id_key" ON "outbox_events"("organization_id", "connector_id", "id");

-- CreateIndex
CREATE INDEX "integration_attempts_organization_id_connector_id_outbox_ev_idx" ON "integration_attempts"("organization_id", "connector_id", "outbox_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "integration_attempts_outbox_event_id_number_key" ON "integration_attempts"("outbox_event_id", "number");

-- AddForeignKey
ALTER TABLE "audit_records" ADD CONSTRAINT "audit_records_organization_id_actor_connector_id_fkey" FOREIGN KEY ("organization_id", "actor_connector_id") REFERENCES "integration_connectors"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sales_order_events" ADD CONSTRAINT "sales_order_events_organization_id_actor_connector_id_fkey" FOREIGN KEY ("organization_id", "actor_connector_id") REFERENCES "integration_connectors"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "integration_connectors" ADD CONSTRAINT "integration_connectors_organization_id_warehouse_id_fkey" FOREIGN KEY ("organization_id", "warehouse_id") REFERENCES "warehouses"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "external_sku_references" ADD CONSTRAINT "external_sku_references_organization_id_connector_id_fkey" FOREIGN KEY ("organization_id", "connector_id") REFERENCES "integration_connectors"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "external_sku_references" ADD CONSTRAINT "external_sku_references_organization_id_sku_id_fkey" FOREIGN KEY ("organization_id", "sku_id") REFERENCES "skus"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inbound_events" ADD CONSTRAINT "inbound_events_organization_id_connector_id_fkey" FOREIGN KEY ("organization_id", "connector_id") REFERENCES "integration_connectors"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "external_order_references" ADD CONSTRAINT "external_order_references_organization_id_connector_id_inb_fkey" FOREIGN KEY ("organization_id", "connector_id", "inbound_event_id") REFERENCES "inbound_events"("organization_id", "connector_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "external_order_references" ADD CONSTRAINT "external_order_references_organization_id_sales_order_id_fkey" FOREIGN KEY ("organization_id", "sales_order_id") REFERENCES "sales_orders"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_organization_id_connector_id_inbound_event_i_fkey" FOREIGN KEY ("organization_id", "connector_id", "inbound_event_id") REFERENCES "inbound_events"("organization_id", "connector_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "integration_attempts" ADD CONSTRAINT "integration_attempts_organization_id_connector_id_outbox_e_fkey" FOREIGN KEY ("organization_id", "connector_id", "outbox_event_id") REFERENCES "outbox_events"("organization_id", "connector_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "audit_records" ADD CONSTRAINT "audit_actor_identity" CHECK (
  num_nonnulls("actor_user_id", "actor_connector_id") = 1
);
ALTER TABLE "sales_order_events" ADD CONSTRAINT "sales_order_actor_identity" CHECK (
  num_nonnulls("actor_user_id", "actor_connector_id") = 1
  AND ("actor_connector_id" IS NULL OR "action" = 'RESERVE')
);
ALTER TABLE "inbound_events" ADD CONSTRAINT "inbound_event_outcome" CHECK (
  ("status" = 'PENDING' AND "processed_at" IS NULL)
  OR ("status" <> 'PENDING' AND "processed_at" IS NOT NULL)
), ADD CONSTRAINT "inbound_event_fingerprint" CHECK ("fingerprint" ~ '^[a-f0-9]{64}$');
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_consistent_state" CHECK (
  "attempts" BETWEEN 0 AND 5
  AND num_nonnulls("completed_at", "failed_at") <= 1
  AND (("lease_until" IS NULL) = ("claim_token" IS NULL))
  AND (num_nonnulls("completed_at", "failed_at") = 0 OR "lease_until" IS NULL)
);
ALTER TABLE "integration_attempts" ADD CONSTRAINT "integration_attempt_state" CHECK (
  "number" BETWEEN 1 AND 5 AND "status" IN ('STARTED', 'SUCCEEDED', 'RETRY', 'FAILED')
);
CREATE INDEX "outbox_eligible_idx" ON "outbox_events" ("available_at", "id")
  WHERE "completed_at" IS NULL AND "failed_at" IS NULL;

COMMIT;
