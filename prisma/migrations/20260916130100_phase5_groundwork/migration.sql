-- CreateEnum
CREATE TYPE "WebhookTopic" AS ENUM ('ORDERS_CREATE', 'ORDERS_UPDATED', 'ORDERS_PAID', 'ORDERS_CANCELLED', 'ORDERS_FULFILLED', 'ORDERS_PARTIALLY_FULFILLED', 'ORDER_TRANSACTIONS_CREATE', 'ORDER_EDITS_CREATE', 'REFUNDS_CREATE', 'RETURNS_CREATE', 'RETURNS_UPDATE', 'FULFILLMENTS_CREATE', 'FULFILLMENTS_UPDATE', 'FULFILLMENT_EVENTS_CREATE', 'PRODUCTS_CREATE', 'PRODUCTS_UPDATE', 'PRODUCTS_DELETE', 'VARIANTS_IN_STOCK', 'VARIANTS_OUT_OF_STOCK', 'COLLECTIONS_CREATE', 'COLLECTIONS_UPDATE', 'COLLECTIONS_DELETE', 'CUSTOMERS_CREATE', 'CUSTOMERS_UPDATE', 'CUSTOMERS_DELETE', 'CUSTOMERS_EMAIL_MARKETING_CONSENT_UPDATE', 'INVENTORY_ITEMS_CREATE', 'INVENTORY_ITEMS_UPDATE', 'INVENTORY_ITEMS_DELETE', 'INVENTORY_LEVELS_UPDATE', 'INVENTORY_LEVELS_CONNECT', 'INVENTORY_LEVELS_DISCONNECT', 'CHECKOUTS_CREATE', 'CHECKOUTS_UPDATE', 'CARTS_CREATE', 'CARTS_UPDATE', 'DRAFT_ORDERS_CREATE', 'DRAFT_ORDERS_UPDATE', 'DRAFT_ORDERS_DELETE', 'DISCOUNTS_CREATE', 'DISCOUNTS_UPDATE', 'DISCOUNTS_DELETE', 'THEMES_PUBLISH', 'SHOP_UPDATE');

-- CreateEnum
CREATE TYPE "WebhookFormat" AS ENUM ('JSON');

-- CreateEnum
CREATE TYPE "WebhookDeliveryStatus" AS ENUM ('PENDING', 'DELIVERING', 'SUCCEEDED', 'FAILED');

-- CreateEnum
CREATE TYPE "AccessTokenKind" AS ENUM ('ADMIN', 'STOREFRONT');

-- CreateEnum
CREATE TYPE "MarketStatus" AS ENUM ('ACTIVE', 'DRAFT');

-- CreateEnum
CREATE TYPE "ReturnStatus" AS ENUM ('REQUESTED', 'OPEN', 'CLOSED', 'DECLINED');

-- CreateEnum
CREATE TYPE "ReturnReason" AS ENUM ('SIZE_TOO_SMALL', 'SIZE_TOO_LARGE', 'UNWANTED', 'NOT_AS_DESCRIBED', 'WRONG_ITEM', 'DEFECTIVE', 'STYLE', 'COLOR', 'OTHER', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "ReturnDeclineReason" AS ENUM ('FINAL_SALE', 'RETURN_PERIOD_ENDED', 'OTHER');

-- AlterEnum

-- AlterTable
ALTER TABLE "Cart" ADD COLUMN     "marketId" TEXT;

-- AlterTable
ALTER TABLE "LineItem" ADD COLUMN     "orderEditId" TEXT;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "marketId" TEXT,
ADD COLUMN     "marketPriceAdjustmentBps" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "presentmentCurrencyCode" CHAR(3),
ADD COLUMN     "presentmentExchangeRate" DECIMAL(18,6);

-- AlterTable
ALTER TABLE "Refund" ADD COLUMN     "returnId" TEXT;

-- CreateTable
CREATE TABLE "WebhookSubscription" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "topic" "WebhookTopic" NOT NULL,
    "uri" TEXT NOT NULL,
    "format" "WebhookFormat" NOT NULL DEFAULT 'JSON',
    "includeFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "metafieldNamespaces" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "filter" TEXT,
    "apiVersion" TEXT NOT NULL DEFAULT '2026-09',
    "sharedSecret" TEXT NOT NULL,
    "secretLast4" TEXT NOT NULL,
    "secretRotatedAt" TIMESTAMP(3),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "disabledReason" TEXT,
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "lastDeliveryAt" TIMESTAMP(3),
    "lastStatus" "WebhookDeliveryStatus",
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WebhookSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookDelivery" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "topic" "WebhookTopic" NOT NULL,
    "eventId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "WebhookDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastResponseStatus" INTEGER,
    "lastResponseBody" TEXT,
    "lastError" TEXT,
    "durationMs" INTEGER,
    "nextAttemptAt" TIMESTAMP(3),
    "attemptedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "test" BOOLEAN NOT NULL DEFAULT false,
    "jobId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccessToken" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "kind" "AccessTokenKind" NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" VARCHAR(8) NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "last4" CHAR(4) NOT NULL,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdByUserId" TEXT,
    "lastUsedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccessToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiRateWindow" (
    "key" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ApiRateWindow_pkey" PRIMARY KEY ("key","windowStart")
);

-- CreateTable
CREATE TABLE "Market" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "status" "MarketStatus" NOT NULL DEFAULT 'DRAFT',
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "currencyCode" CHAR(3),
    "displayRate" DECIMAL(18,6),
    "priceAdjustmentBps" INTEGER NOT NULL DEFAULT 0,
    "subfolderSuffix" TEXT,
    "defaultLocale" TEXT NOT NULL DEFAULT 'en',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Market_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketRegion" (
    "storeId" TEXT NOT NULL,
    "marketId" TEXT NOT NULL,
    "countryCode" CHAR(2) NOT NULL,

    CONSTRAINT "MarketRegion_pkey" PRIMARY KEY ("marketId","countryCode")
);

-- CreateTable
CREATE TABLE "Return" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "status" "ReturnStatus" NOT NULL DEFAULT 'OPEN',
    "note" TEXT,
    "requestedAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "declinedAt" TIMESTAMP(3),
    "declineReason" "ReturnDeclineReason",
    "declineNote" TEXT,
    "closedAt" TIMESTAMP(3),
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Return_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReturnLineItem" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "returnId" TEXT NOT NULL,
    "lineItemId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "receivedQuantity" INTEGER NOT NULL DEFAULT 0,
    "restockedQuantity" INTEGER NOT NULL DEFAULT 0,
    "damagedQuantity" INTEGER NOT NULL DEFAULT 0,
    "refundedQuantity" INTEGER NOT NULL DEFAULT 0,
    "reason" "ReturnReason" NOT NULL DEFAULT 'UNKNOWN',
    "reasonNote" TEXT,

    CONSTRAINT "ReturnLineItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderEdit" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "refundId" TEXT,
    "reason" TEXT,
    "notifyCustomer" BOOLEAN NOT NULL DEFAULT false,
    "addedSubtotal" INTEGER NOT NULL DEFAULT 0,
    "addedTax" INTEGER NOT NULL DEFAULT 0,
    "addedTotal" INTEGER NOT NULL DEFAULT 0,
    "removedSubtotal" INTEGER NOT NULL DEFAULT 0,
    "removedTax" INTEGER NOT NULL DEFAULT 0,
    "removedTotal" INTEGER NOT NULL DEFAULT 0,
    "appliedAt" TIMESTAMP(3),
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderEdit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WebhookSubscription_storeId_enabled_idx" ON "WebhookSubscription"("storeId", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookSubscription_storeId_topic_uri_key" ON "WebhookSubscription"("storeId", "topic", "uri");

-- CreateIndex
CREATE INDEX "WebhookDelivery_storeId_status_nextAttemptAt_idx" ON "WebhookDelivery"("storeId", "status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "WebhookDelivery_storeId_createdAt_idx" ON "WebhookDelivery"("storeId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "WebhookDelivery_subscriptionId_createdAt_idx" ON "WebhookDelivery"("subscriptionId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "WebhookDelivery_subscriptionId_eventId_key" ON "WebhookDelivery"("subscriptionId", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "AccessToken_tokenHash_key" ON "AccessToken"("tokenHash");

-- CreateIndex
CREATE INDEX "AccessToken_storeId_kind_createdAt_idx" ON "AccessToken"("storeId", "kind", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "ApiRateWindow_windowStart_idx" ON "ApiRateWindow"("windowStart");

-- CreateIndex
CREATE INDEX "Market_storeId_idx" ON "Market"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "Market_storeId_handle_key" ON "Market"("storeId", "handle");

-- CreateIndex
CREATE UNIQUE INDEX "MarketRegion_storeId_countryCode_key" ON "MarketRegion"("storeId", "countryCode");

-- CreateIndex
CREATE INDEX "Return_orderId_idx" ON "Return"("orderId");

-- CreateIndex
CREATE INDEX "Return_storeId_status_createdAt_idx" ON "Return"("storeId", "status", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "Return_orderId_number_key" ON "Return"("orderId", "number");

-- CreateIndex
CREATE INDEX "ReturnLineItem_storeId_idx" ON "ReturnLineItem"("storeId");

-- CreateIndex
CREATE INDEX "ReturnLineItem_lineItemId_idx" ON "ReturnLineItem"("lineItemId");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnLineItem_returnId_lineItemId_key" ON "ReturnLineItem"("returnId", "lineItemId");

-- CreateIndex
CREATE UNIQUE INDEX "OrderEdit_refundId_key" ON "OrderEdit"("refundId");

-- CreateIndex
CREATE INDEX "OrderEdit_orderId_idx" ON "OrderEdit"("orderId");

-- CreateIndex
CREATE INDEX "OrderEdit_storeId_createdAt_idx" ON "OrderEdit"("storeId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "LineItem_orderEditId_idx" ON "LineItem"("orderEditId");

-- CreateIndex
CREATE INDEX "Refund_returnId_idx" ON "Refund"("returnId");

-- AddForeignKey
ALTER TABLE "Cart" ADD CONSTRAINT "Cart_marketId_fkey" FOREIGN KEY ("marketId") REFERENCES "Market"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_marketId_fkey" FOREIGN KEY ("marketId") REFERENCES "Market"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LineItem" ADD CONSTRAINT "LineItem_orderEditId_fkey" FOREIGN KEY ("orderEditId") REFERENCES "OrderEdit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "Return"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookSubscription" ADD CONSTRAINT "WebhookSubscription_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "WebhookSubscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccessToken" ADD CONSTRAINT "AccessToken_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccessToken" ADD CONSTRAINT "AccessToken_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Market" ADD CONSTRAINT "Market_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketRegion" ADD CONSTRAINT "MarketRegion_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketRegion" ADD CONSTRAINT "MarketRegion_marketId_fkey" FOREIGN KEY ("marketId") REFERENCES "Market"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Return" ADD CONSTRAINT "Return_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Return" ADD CONSTRAINT "Return_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnLineItem" ADD CONSTRAINT "ReturnLineItem_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnLineItem" ADD CONSTRAINT "ReturnLineItem_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "Return"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnLineItem" ADD CONSTRAINT "ReturnLineItem_lineItemId_fkey" FOREIGN KEY ("lineItemId") REFERENCES "LineItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderEdit" ADD CONSTRAINT "OrderEdit_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderEdit" ADD CONSTRAINT "OrderEdit_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderEdit" ADD CONSTRAINT "OrderEdit_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "Refund"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ───────────── hand-written: what Prisma's schema language cannot say ─────────────

-- one live token name per store and API; a revoked token frees its name
CREATE UNIQUE INDEX "AccessToken_live_name_per_store_kind" ON "AccessToken" ("storeId", "kind", lower("name")) WHERE "revokedAt" IS NULL;
-- storefront tokens are a fixed public surface: never staff scopes
ALTER TABLE "AccessToken" ADD CONSTRAINT "AccessToken_storefront_no_scopes" CHECK ("kind" <> 'STOREFRONT' OR cardinality("scopes") = 0);

-- a subscription always points at an absolute http(s) address (the zod schema is the real gate)
ALTER TABLE "WebhookSubscription" ADD CONSTRAINT "WebhookSubscription_uri_absolute" CHECK ("uri" ~ '^https?://');
-- only rows still owed an attempt, so the retry scan stays off the log's bulk
CREATE INDEX "WebhookDelivery_due_idx" ON "WebhookDelivery" ("nextAttemptAt", "storeId") WHERE "status" IN ('PENDING', 'DELIVERING');

-- one primary market per store; the adjustment range; a display currency always comes with its rate
CREATE UNIQUE INDEX "Market_one_primary_per_store" ON "Market" ("storeId") WHERE "isPrimary";
ALTER TABLE "Market" ADD CONSTRAINT "Market_price_adjustment_range" CHECK ("priceAdjustmentBps" BETWEEN -9000 AND 10000);
ALTER TABLE "Market" ADD CONSTRAINT "Market_display_currency_needs_rate" CHECK (("currencyCode" IS NULL) = ("displayRate" IS NULL) AND ("displayRate" IS NULL OR "displayRate" > 0));
-- every existing store gets its primary (catch-all) market; new stores get one from seedStoreDefaults
INSERT INTO "Market" ("id", "storeId", "name", "handle", "status", "isPrimary", "priceAdjustmentBps", "defaultLocale", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, s."id", 'Primary market', 'primary', 'ACTIVE', true, 0, 'en', now(), now() FROM "Store" s;

-- return line quantities can only move in the directions the flow allows
ALTER TABLE "ReturnLineItem"
  ADD CONSTRAINT "ReturnLineItem_quantity_positive" CHECK ("quantity" > 0),
  ADD CONSTRAINT "ReturnLineItem_received_within_quantity" CHECK ("receivedQuantity" >= 0 AND "receivedQuantity" <= "quantity"),
  ADD CONSTRAINT "ReturnLineItem_disposition_within_received" CHECK ("restockedQuantity" >= 0 AND "damagedQuantity" >= 0 AND "restockedQuantity" + "damagedQuantity" <= "receivedQuantity"),
  ADD CONSTRAINT "ReturnLineItem_refunded_within_quantity" CHECK ("refundedQuantity" >= 0 AND "refundedQuantity" <= "quantity");
