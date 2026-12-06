-- CreateEnum
CREATE TYPE "ObjectionStatus" AS ENUM ('AWAITING_PAYMENT', 'PAID', 'UPHELD', 'REJECTED');

-- CreateTable
CREATE TABLE "objections" (
    "id" TEXT NOT NULL,
    "application_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "shift" INTEGER NOT NULL,
    "question" INTEGER NOT NULL,
    "claimed_answer" TEXT,
    "reason" TEXT NOT NULL,
    "status" "ObjectionStatus" NOT NULL DEFAULT 'AWAITING_PAYMENT',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMP(3),

    CONSTRAINT "objections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "objection_decisions" (
    "shift" INTEGER NOT NULL,
    "question" INTEGER NOT NULL,
    "outcome" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "decided_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "objection_decisions_pkey" PRIMARY KEY ("shift","question")
);

-- CreateIndex
CREATE INDEX "objections_shift_question_status_idx" ON "objections"("shift", "question", "status");

-- CreateIndex
CREATE UNIQUE INDEX "objections_application_id_shift_question_key" ON "objections"("application_id", "shift", "question");
