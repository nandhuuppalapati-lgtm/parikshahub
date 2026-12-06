-- CreateEnum
CREATE TYPE "CardStatus" AS ENUM ('QUEUED', 'READY', 'SUPERSEDED');

-- CreateTable
CREATE TABLE "candidates" (
    "application_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "photo_key" TEXT,
    "photo_version" INTEGER NOT NULL,

    CONSTRAINT "candidates_pkey" PRIMARY KEY ("application_id")
);

-- CreateTable
CREATE TABLE "seats" (
    "application_id" TEXT NOT NULL,
    "centre_code" TEXT NOT NULL,
    "centre_name" TEXT NOT NULL,
    "district" INTEGER NOT NULL,
    "shift" INTEGER NOT NULL,
    "seat_no" INTEGER NOT NULL,
    "scribe_seat_no" INTEGER,

    CONSTRAINT "seats_pkey" PRIMARY KEY ("application_id")
);

-- CreateTable
CREATE TABLE "admit_cards" (
    "id" TEXT NOT NULL,
    "application_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "CardStatus" NOT NULL DEFAULT 'QUEUED',
    "reason" TEXT NOT NULL,
    "verify_token" TEXT NOT NULL,
    "pdf_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ready_at" TIMESTAMP(3),

    CONSTRAINT "admit_cards_pkey" PRIMARY KEY ("id")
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
CREATE UNIQUE INDEX "candidates_user_id_key" ON "candidates"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "admit_cards_verify_token_key" ON "admit_cards"("verify_token");

-- CreateIndex
CREATE INDEX "admit_cards_status_idx" ON "admit_cards"("status");

-- CreateIndex
CREATE UNIQUE INDEX "admit_cards_application_id_version_key" ON "admit_cards"("application_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_seq_key" ON "outbox"("seq");

-- CreateIndex
CREATE INDEX "outbox_sent_at_seq_idx" ON "outbox"("sent_at", "seq");

-- No duplicates: at most one current (not superseded) card per candidate.
CREATE UNIQUE INDEX "one_current_card" ON "admit_cards" ("application_id") WHERE "status" <> 'SUPERSEDED';
