-- CreateEnum
CREATE TYPE "RunStatus" AS ENUM ('QUEUED', 'RUNNING', 'DONE', 'FAILED');

-- CreateTable
CREATE TABLE "candidates" (
    "application_id" TEXT NOT NULL,
    "districts" INTEGER[],
    "needs_accessibility" BOOLEAN NOT NULL,
    "needs_scribe" BOOLEAN NOT NULL,
    "submitted_at" TIMESTAMP(3) NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "candidates_pkey" PRIMARY KEY ("application_id")
);

-- CreateTable
CREATE TABLE "centres" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "district" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "seats_per_shift" INTEGER NOT NULL,
    "ground_floor_seats" INTEGER NOT NULL,
    "cancelled" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "centres_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "allocation_runs" (
    "id" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "allow_shortfall" BOOLEAN NOT NULL DEFAULT false,
    "matches" BOOLEAN,
    "status" "RunStatus" NOT NULL DEFAULT 'QUEUED',
    "candidates" INTEGER,
    "allocated" INTEGER,
    "unallocated" INTEGER,
    "input_hash" TEXT,
    "result_hash" TEXT,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "allocation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seat_allocations" (
    "application_id" TEXT NOT NULL,
    "centre_id" TEXT NOT NULL,
    "shift" INTEGER NOT NULL,
    "seat_no" INTEGER NOT NULL,
    "scribe_seat_no" INTEGER,
    "ground_floor" BOOLEAN NOT NULL,
    "run_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seat_allocations_pkey" PRIMARY KEY ("application_id")
);

-- CreateTable
CREATE TABLE "unallocated" (
    "application_id" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,

    CONSTRAINT "unallocated_pkey" PRIMARY KEY ("application_id")
);

-- CreateTable
CREATE TABLE "outbox" (
    "id" TEXT NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "trace_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMP(3),

    CONSTRAINT "outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processed_messages" (
    "message_id" TEXT NOT NULL,
    "consumer" TEXT NOT NULL,
    "processed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "processed_messages_pkey" PRIMARY KEY ("message_id","consumer")
);

-- CreateIndex
CREATE UNIQUE INDEX "centres_code_key" ON "centres"("code");

-- CreateIndex
CREATE INDEX "centres_district_code_idx" ON "centres"("district", "code");

-- CreateIndex
CREATE INDEX "seat_allocations_centre_id_shift_idx" ON "seat_allocations"("centre_id", "shift");

-- CreateIndex
CREATE UNIQUE INDEX "seat_allocations_centre_id_shift_seat_no_key" ON "seat_allocations"("centre_id", "shift", "seat_no");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_seq_key" ON "outbox"("seq");

-- CreateIndex
CREATE INDEX "outbox_sent_at_seq_idx" ON "outbox"("sent_at", "seq");

-- Only one allocation run may be queued or running at a time (two admins clicking at once: one wins).
CREATE UNIQUE INDEX "one_active_allocation_run" ON "allocation_runs" ((true)) WHERE "status" IN ('QUEUED', 'RUNNING');

-- Seat numbers start at 1 (the capacity limit itself is checked inside the run's transaction).
ALTER TABLE "seat_allocations" ADD CONSTRAINT "seat_no_positive" CHECK ("seat_no" >= 1);
