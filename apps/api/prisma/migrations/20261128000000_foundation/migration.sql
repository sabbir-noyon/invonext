BEGIN;

CREATE TABLE "foundation_checkpoints" (
  "name" TEXT NOT NULL,
  CONSTRAINT "foundation_checkpoints_pkey" PRIMARY KEY ("name")
);

INSERT INTO "foundation_checkpoints" ("name") VALUES ('phase-0');

COMMIT;
