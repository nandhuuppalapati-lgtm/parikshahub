-- CreateTable
CREATE TABLE "departments" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "posts" INTEGER NOT NULL,
    "webhook_url" TEXT NOT NULL,
    "secret" TEXT NOT NULL,

    CONSTRAINT "departments_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "department_deliveries" (
    "id" TEXT NOT NULL,
    "department_code" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL,
    "delivered_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "department_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "department_deliveries_delivered_at_next_attempt_at_idx" ON "department_deliveries"("delivered_at", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "department_deliveries_department_code_revision_key" ON "department_deliveries"("department_code", "revision");
