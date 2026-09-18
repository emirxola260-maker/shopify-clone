-- CreateEnum
CREATE TYPE "EmailSuppressionReason" AS ENUM ('BOUNCED', 'COMPLAINED', 'MANUAL');

-- AlterTable
ALTER TABLE "Discount" ADD COLUMN     "includeRestOfWorld" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Review" ALTER COLUMN "email" DROP NOT NULL;

-- CreateTable
CREATE TABLE "Dispute" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "stripeDisputeId" TEXT NOT NULL,
    "stripeChargeId" TEXT,
    "stripePaymentIntentId" TEXT,
    "amount" INTEGER NOT NULL,
    "currencyCode" CHAR(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "evidenceDueBy" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Dispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GiftCardHold" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "cartId" TEXT NOT NULL,
    "giftCardId" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GiftCardHold_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailSuppression" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "reason" "EmailSuppressionReason" NOT NULL,
    "providerMessageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailSuppression_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Dispute_stripeDisputeId_key" ON "Dispute"("stripeDisputeId");

-- CreateIndex
CREATE INDEX "Dispute_storeId_createdAt_idx" ON "Dispute"("storeId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Dispute_orderId_idx" ON "Dispute"("orderId");

-- CreateIndex
CREATE INDEX "GiftCardHold_storeId_expiresAt_idx" ON "GiftCardHold"("storeId", "expiresAt");

-- CreateIndex
CREATE INDEX "GiftCardHold_cartId_idx" ON "GiftCardHold"("cartId");

-- CreateIndex
CREATE INDEX "GiftCardHold_giftCardId_idx" ON "GiftCardHold"("giftCardId");

-- CreateIndex
CREATE UNIQUE INDEX "GiftCardHold_cartId_giftCardId_key" ON "GiftCardHold"("cartId", "giftCardId");

-- CreateIndex
CREATE INDEX "EmailSuppression_storeId_createdAt_idx" ON "EmailSuppression"("storeId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "EmailSuppression_storeId_email_key" ON "EmailSuppression"("storeId", "email");

-- CreateIndex
CREATE INDEX "Job_status_finishedAt_idx" ON "Job"("status", "finishedAt");

-- CreateIndex
CREATE INDEX "NotificationDelivery_createdAt_idx" ON "NotificationDelivery"("createdAt");

-- CreateIndex
CREATE INDEX "OrderTransaction_stripeChargeId_idx" ON "OrderTransaction"("stripeChargeId");

-- CreateIndex
CREATE INDEX "StorefrontEvent_occurredAt_idx" ON "StorefrontEvent"("occurredAt");

-- AddForeignKey
ALTER TABLE "Dispute" ADD CONSTRAINT "Dispute_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Dispute" ADD CONSTRAINT "Dispute_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCardHold" ADD CONSTRAINT "GiftCardHold_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCardHold" ADD CONSTRAINT "GiftCardHold_cartId_fkey" FOREIGN KEY ("cartId") REFERENCES "Cart"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCardHold" ADD CONSTRAINT "GiftCardHold_giftCardId_fkey" FOREIGN KEY ("giftCardId") REFERENCES "GiftCard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailSuppression" ADD CONSTRAINT "EmailSuppression_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ───────────── hand-written: what Prisma's schema language cannot say ─────────────

-- One customer per store per email regardless of case. "Customer_storeId_email_key" (the plain,
-- case-sensitive unique Prisma manages) deliberately STAYS: the generated client's storeId_email
-- compound selector is built from it, and every future `migrate diff` would try to put it back.
-- This is a second, case-folded unique beside it — the AccessToken lower("name") precedent one file
-- over (20260916130100_phase5_groundwork). Partial on NOT NULL because a redacted customer's email
-- is nulled, and many redacted rows must coexist.
-- Fail loudly first: CREATE UNIQUE INDEX would also fail on a collision, but with Postgres's own
-- "could not create unique index" and a row ctid nobody can act on. This names the store and the
-- address, and aborts the whole migration (one transaction) rather than leaving half of it applied.
DO $$
DECLARE offender RECORD;
BEGIN
  SELECT "storeId", lower("email") AS folded, count(*) AS n
    INTO offender
    FROM "Customer"
   WHERE "email" IS NOT NULL
   GROUP BY 1, 2
  HAVING count(*) > 1
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION
      'Customer_storeId_email_lower_key: store % already holds % customers whose email folds to %. Merge them, then re-run this migration.',
      offender."storeId", offender.n, offender.folded;
  END IF;
END $$;

CREATE UNIQUE INDEX "Customer_storeId_email_lower_key" ON "Customer" ("storeId", lower("email")) WHERE "email" IS NOT NULL;
