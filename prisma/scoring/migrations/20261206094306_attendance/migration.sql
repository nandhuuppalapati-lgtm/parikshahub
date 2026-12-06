-- CreateEnum
CREATE TYPE "AttendanceStatus" AS ENUM ('PRESENT', 'ABSENT');

-- AlterEnum
ALTER TYPE "SheetStatus" ADD VALUE 'VOIDED';

-- CreateTable
CREATE TABLE "attendance" (
    "application_id" TEXT NOT NULL,
    "shift" INTEGER NOT NULL,
    "status" "AttendanceStatus" NOT NULL,
    "centre_code" TEXT NOT NULL,
    "recorded_at" TIMESTAMP(3) NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_pkey" PRIMARY KEY ("application_id")
);

-- CreateIndex
CREATE INDEX "attendance_shift_status_idx" ON "attendance"("shift", "status");
