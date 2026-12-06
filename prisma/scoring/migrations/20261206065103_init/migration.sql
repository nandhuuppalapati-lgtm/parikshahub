-- CreateEnum
CREATE TYPE "SheetStatus" AS ENUM ('RECEIVED', 'READ', 'SCORED', 'NEEDS_REVIEW');

-- CreateTable
CREATE TABLE "exam_candidates" (
    "application_id" TEXT NOT NULL,
    "user_id" TEXT,
    "shift" INTEGER,

    CONSTRAINT "exam_candidates_pkey" PRIMARY KEY ("application_id")
);

-- CreateTable
CREATE TABLE "upload_batches" (
    "id" TEXT NOT NULL,
    "hub_id" TEXT NOT NULL,
    "expected" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "upload_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sheets" (
    "id" TEXT NOT NULL,
    "batch_id" TEXT NOT NULL,
    "image_key" TEXT NOT NULL,
    "content_hash" TEXT NOT NULL,
    "status" "SheetStatus" NOT NULL DEFAULT 'RECEIVED',
    "review_reason" TEXT,
    "application_id" TEXT,
    "shift" INTEGER,
    "responses" JSONB,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sheets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "answer_keys" (
    "id" TEXT NOT NULL,
    "shift" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "answers" JSONB NOT NULL,
    "dropped" INTEGER[],
    "note" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "answer_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scores" (
    "sheet_id" TEXT NOT NULL,
    "key_id" TEXT NOT NULL,
    "application_id" TEXT NOT NULL,
    "shift" INTEGER NOT NULL,
    "raw_quarters" INTEGER NOT NULL,
    "correct" INTEGER NOT NULL,
    "wrong" INTEGER NOT NULL,
    "blank" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scores_pkey" PRIMARY KEY ("sheet_id","key_id")
);

-- CreateTable
CREATE TABLE "rescore_runs" (
    "key_id" TEXT NOT NULL,
    "shift" INTEGER NOT NULL,
    "cursor" TEXT NOT NULL DEFAULT '',
    "done" INTEGER NOT NULL DEFAULT 0,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "rescore_runs_pkey" PRIMARY KEY ("key_id")
);

-- CreateTable
CREATE TABLE "normalisation_runs" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "key_ids" TEXT[],
    "stats" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "normalisation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "normalised_scores" (
    "run_id" TEXT NOT NULL,
    "application_id" TEXT NOT NULL,
    "sheet_id" TEXT NOT NULL,
    "key_id" TEXT NOT NULL,
    "shift" INTEGER NOT NULL,
    "raw" DECIMAL(7,2) NOT NULL,
    "normalised" DECIMAL(7,2) NOT NULL,
    "wrong" INTEGER NOT NULL,

    CONSTRAINT "normalised_scores_pkey" PRIMARY KEY ("run_id","application_id")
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
CREATE UNIQUE INDEX "exam_candidates_user_id_key" ON "exam_candidates"("user_id");

-- CreateIndex
CREATE INDEX "sheets_batch_id_idx" ON "sheets"("batch_id");

-- CreateIndex
CREATE INDEX "sheets_shift_status_id_idx" ON "sheets"("shift", "status", "id");

-- CreateIndex
CREATE INDEX "sheets_status_idx" ON "sheets"("status");

-- CreateIndex
CREATE UNIQUE INDEX "answer_keys_shift_version_key" ON "answer_keys"("shift", "version");

-- CreateIndex
CREATE INDEX "scores_key_id_idx" ON "scores"("key_id");

-- CreateIndex
CREATE UNIQUE INDEX "normalisation_runs_version_key" ON "normalisation_runs"("version");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_seq_key" ON "outbox"("seq");

-- CreateIndex
CREATE INDEX "outbox_sent_at_seq_idx" ON "outbox"("sent_at", "seq");
