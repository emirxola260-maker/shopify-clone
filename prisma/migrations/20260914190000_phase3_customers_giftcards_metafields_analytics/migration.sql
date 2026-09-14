-- CreateEnum
CREATE TYPE "GiftCardTransactionKind" AS ENUM ('CREDIT', 'DEBIT');

-- CreateEnum
CREATE TYPE "MetafieldOwnerType" AS ENUM ('PRODUCT', 'PRODUCTVARIANT', 'COLLECTION', 'CUSTOMER', 'ORDER', 'DRAFTORDER', 'PAGE', 'BLOG', 'ARTICLE', 'SHOP', 'LOCATION', 'MARKET', 'DISCOUNT');

-- CreateEnum
CREATE TYPE "MetaobjectPublishStatus" AS ENUM ('ACTIVE', 'DRAFT');

-- CreateEnum
CREATE TYPE "NotificationKind" AS ENUM ('ORDER_CONFIRMATION', 'ORDER_CANCELLED', 'ORDER_REFUND', 'ORDER_PAYMENT_PENDING_INSTRUCTIONS', 'DRAFT_ORDER_INVOICE', 'ABANDONED_CHECKOUT', 'SHIPPING_CONFIRMATION', 'SHIPPING_UPDATE', 'OUT_FOR_DELIVERY', 'DELIVERED', 'READY_FOR_PICKUP', 'PICKED_UP', 'GIFT_CARD_CREATED', 'CUSTOMER_LOGIN_CODE', 'CUSTOMER_WELCOME', 'STAFF_NEW_ORDER', 'STAFF_PAYMENT_FAILED');

-- CreateEnum
CREATE TYPE "NotificationChannel" AS ENUM ('EMAIL');

-- CreateEnum
CREATE TYPE "NotificationDeliveryStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED', 'SUPPRESSED');

-- CreateEnum
CREATE TYPE "StorefrontEventType" AS ENUM ('PAGE_VIEW', 'PRODUCT_VIEW', 'COLLECTION_VIEW', 'SEARCH', 'ADD_TO_CART', 'REMOVE_FROM_CART', 'CART_VIEW', 'CHECKOUT_STARTED', 'CHECKOUT_CONTACT_INFO_SUBMITTED', 'CHECKOUT_SHIPPING_INFO_SUBMITTED', 'PAYMENT_INFO_SUBMITTED', 'CHECKOUT_COMPLETED');

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "lastLoginAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "OrderTransaction" ADD COLUMN     "giftCardId" TEXT;

-- CreateTable
CREATE TABLE "GiftCard" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "lastCharacters" CHAR(4) NOT NULL,
    "initialValue" INTEGER NOT NULL,
    "balance" INTEGER NOT NULL,
    "currencyCode" CHAR(3) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "expiresOn" DATE,
    "note" TEXT,
    "templateSuffix" TEXT,
    "customerId" TEXT,
    "orderId" TEXT,
    "lineItemId" TEXT,
    "recipientEmail" TEXT,
    "recipientPreferredName" TEXT,
    "recipientMessage" TEXT,
    "sendNotificationAt" TIMESTAMP(3),
    "notificationSentAt" TIMESTAMP(3),
    "deactivatedAt" TIMESTAMP(3),
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GiftCard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GiftCardTransaction" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "giftCardId" TEXT NOT NULL,
    "kind" "GiftCardTransactionKind" NOT NULL,
    "amount" INTEGER NOT NULL,
    "note" TEXT,
    "orderId" TEXT,
    "refundId" TEXT,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GiftCardTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CartAppliedGiftCard" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "cartId" TEXT NOT NULL,
    "giftCardId" TEXT NOT NULL,
    "amountUsed" INTEGER NOT NULL,
    "balanceAtApply" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CartAppliedGiftCard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MetafieldDefinition" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "ownerType" "MetafieldOwnerType" NOT NULL,
    "namespace" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "type" TEXT NOT NULL,
    "validations" JSONB NOT NULL DEFAULT '[]',
    "pinnedPosition" INTEGER,
    "storefrontAccess" BOOLEAN NOT NULL DEFAULT true,
    "useAsCollectionCondition" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MetafieldDefinition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Metafield" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "ownerType" "MetafieldOwnerType" NOT NULL,
    "ownerId" TEXT NOT NULL,
    "namespace" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "definitionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Metafield_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MetaobjectDefinition" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "displayNameKey" TEXT,
    "storefrontAccess" BOOLEAN NOT NULL DEFAULT true,
    "publishable" BOOLEAN NOT NULL DEFAULT false,
    "renderable" BOOLEAN NOT NULL DEFAULT false,
    "metaTitleKey" TEXT,
    "metaDescriptionKey" TEXT,
    "onlineStoreEnabled" BOOLEAN NOT NULL DEFAULT false,
    "onlineStoreUrlHandle" TEXT,
    "canCreateRedirects" BOOLEAN NOT NULL DEFAULT false,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MetaobjectDefinition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MetaobjectFieldDefinition" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "definitionId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "type" TEXT NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "validations" JSONB NOT NULL DEFAULT '[]',
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "MetaobjectFieldDefinition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Metaobject" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "definitionId" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "fields" JSONB NOT NULL DEFAULT '{}',
    "publishStatus" "MetaobjectPublishStatus" NOT NULL DEFAULT 'ACTIVE',
    "templateSuffix" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Metaobject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationTemplate" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "kind" "NotificationKind" NOT NULL,
    "channel" "NotificationChannel" NOT NULL DEFAULT 'EMAIL',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "subject" TEXT,
    "body" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationDelivery" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "kind" "NotificationKind" NOT NULL,
    "channel" "NotificationChannel" NOT NULL DEFAULT 'EMAIL',
    "recipient" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "status" "NotificationDeliveryStatus" NOT NULL DEFAULT 'QUEUED',
    "providerMessageId" TEXT,
    "error" TEXT,
    "orderId" TEXT,
    "customerId" TEXT,
    "cartId" TEXT,
    "jobId" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NotificationDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StorefrontEvent" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "type" "StorefrontEventType" NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "visitorId" TEXT NOT NULL,
    "sessionId" TEXT,
    "customerId" TEXT,
    "cartId" TEXT,
    "orderId" TEXT,
    "path" TEXT,
    "referrer" TEXT,
    "utmSource" TEXT,
    "utmMedium" TEXT,
    "utmCampaign" TEXT,
    "utmTerm" TEXT,
    "utmContent" TEXT,
    "productId" TEXT,
    "variantId" TEXT,
    "collectionId" TEXT,
    "searchQuery" TEXT,
    "quantity" INTEGER,
    "value" INTEGER,
    "currencyCode" CHAR(3),
    "countryCode" CHAR(2),
    "deviceType" TEXT,
    "userAgent" TEXT,
    "data" JSONB,

    CONSTRAINT "StorefrontEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerSegment" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "query" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerSegment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organizationRole" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "permission" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "organizationRole_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GiftCard_storeId_customerId_idx" ON "GiftCard"("storeId", "customerId");

-- CreateIndex
CREATE INDEX "GiftCard_storeId_lastCharacters_idx" ON "GiftCard"("storeId", "lastCharacters");

-- CreateIndex
CREATE INDEX "GiftCard_storeId_createdAt_idx" ON "GiftCard"("storeId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "GiftCard_storeId_codeHash_key" ON "GiftCard"("storeId", "codeHash");

-- CreateIndex
CREATE INDEX "GiftCardTransaction_giftCardId_createdAt_idx" ON "GiftCardTransaction"("giftCardId", "createdAt");

-- CreateIndex
CREATE INDEX "GiftCardTransaction_storeId_idx" ON "GiftCardTransaction"("storeId");

-- CreateIndex
CREATE INDEX "CartAppliedGiftCard_storeId_idx" ON "CartAppliedGiftCard"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "CartAppliedGiftCard_cartId_giftCardId_key" ON "CartAppliedGiftCard"("cartId", "giftCardId");

-- CreateIndex
CREATE UNIQUE INDEX "MetafieldDefinition_storeId_ownerType_namespace_key_key" ON "MetafieldDefinition"("storeId", "ownerType", "namespace", "key");

-- CreateIndex
CREATE INDEX "Metafield_storeId_ownerType_ownerId_idx" ON "Metafield"("storeId", "ownerType", "ownerId");

-- CreateIndex
CREATE INDEX "Metafield_storeId_namespace_key_idx" ON "Metafield"("storeId", "namespace", "key");

-- CreateIndex
CREATE UNIQUE INDEX "Metafield_storeId_ownerType_ownerId_namespace_key_key" ON "Metafield"("storeId", "ownerType", "ownerId", "namespace", "key");

-- CreateIndex
CREATE UNIQUE INDEX "MetaobjectDefinition_storeId_type_key" ON "MetaobjectDefinition"("storeId", "type");

-- CreateIndex
CREATE INDEX "MetaobjectFieldDefinition_storeId_idx" ON "MetaobjectFieldDefinition"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "MetaobjectFieldDefinition_definitionId_key_key" ON "MetaobjectFieldDefinition"("definitionId", "key");

-- CreateIndex
CREATE INDEX "Metaobject_storeId_definitionId_updatedAt_idx" ON "Metaobject"("storeId", "definitionId", "updatedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "Metaobject_definitionId_handle_key" ON "Metaobject"("definitionId", "handle");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationTemplate_storeId_kind_channel_key" ON "NotificationTemplate"("storeId", "kind", "channel");

-- CreateIndex
CREATE INDEX "NotificationDelivery_storeId_createdAt_idx" ON "NotificationDelivery"("storeId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "NotificationDelivery_storeId_orderId_idx" ON "NotificationDelivery"("storeId", "orderId");

-- CreateIndex
CREATE INDEX "StorefrontEvent_storeId_occurredAt_idx" ON "StorefrontEvent"("storeId", "occurredAt" DESC);

-- CreateIndex
CREATE INDEX "StorefrontEvent_storeId_type_occurredAt_idx" ON "StorefrontEvent"("storeId", "type", "occurredAt" DESC);

-- CreateIndex
CREATE INDEX "StorefrontEvent_storeId_visitorId_occurredAt_idx" ON "StorefrontEvent"("storeId", "visitorId", "occurredAt");

-- CreateIndex
CREATE INDEX "StorefrontEvent_storeId_sessionId_idx" ON "StorefrontEvent"("storeId", "sessionId");

-- CreateIndex
CREATE INDEX "StorefrontEvent_storeId_productId_occurredAt_idx" ON "StorefrontEvent"("storeId", "productId", "occurredAt");

-- CreateIndex
CREATE INDEX "StorefrontEvent_cartId_idx" ON "StorefrontEvent"("cartId");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerSegment_storeId_name_key" ON "CustomerSegment"("storeId", "name");

-- CreateIndex
CREATE INDEX "organizationRole_organizationId_idx" ON "organizationRole"("organizationId");

-- CreateIndex
CREATE INDEX "organizationRole_role_idx" ON "organizationRole"("role");

-- AddForeignKey
ALTER TABLE "OrderTransaction" ADD CONSTRAINT "OrderTransaction_giftCardId_fkey" FOREIGN KEY ("giftCardId") REFERENCES "GiftCard"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCard" ADD CONSTRAINT "GiftCard_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCard" ADD CONSTRAINT "GiftCard_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCard" ADD CONSTRAINT "GiftCard_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCard" ADD CONSTRAINT "GiftCard_lineItemId_fkey" FOREIGN KEY ("lineItemId") REFERENCES "LineItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCardTransaction" ADD CONSTRAINT "GiftCardTransaction_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCardTransaction" ADD CONSTRAINT "GiftCardTransaction_giftCardId_fkey" FOREIGN KEY ("giftCardId") REFERENCES "GiftCard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCardTransaction" ADD CONSTRAINT "GiftCardTransaction_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCardTransaction" ADD CONSTRAINT "GiftCardTransaction_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "Refund"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CartAppliedGiftCard" ADD CONSTRAINT "CartAppliedGiftCard_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CartAppliedGiftCard" ADD CONSTRAINT "CartAppliedGiftCard_cartId_fkey" FOREIGN KEY ("cartId") REFERENCES "Cart"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CartAppliedGiftCard" ADD CONSTRAINT "CartAppliedGiftCard_giftCardId_fkey" FOREIGN KEY ("giftCardId") REFERENCES "GiftCard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MetafieldDefinition" ADD CONSTRAINT "MetafieldDefinition_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Metafield" ADD CONSTRAINT "Metafield_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Metafield" ADD CONSTRAINT "Metafield_definitionId_fkey" FOREIGN KEY ("definitionId") REFERENCES "MetafieldDefinition"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MetaobjectDefinition" ADD CONSTRAINT "MetaobjectDefinition_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MetaobjectFieldDefinition" ADD CONSTRAINT "MetaobjectFieldDefinition_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MetaobjectFieldDefinition" ADD CONSTRAINT "MetaobjectFieldDefinition_definitionId_fkey" FOREIGN KEY ("definitionId") REFERENCES "MetaobjectDefinition"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Metaobject" ADD CONSTRAINT "Metaobject_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Metaobject" ADD CONSTRAINT "Metaobject_definitionId_fkey" FOREIGN KEY ("definitionId") REFERENCES "MetaobjectDefinition"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationTemplate" ADD CONSTRAINT "NotificationTemplate_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationDelivery" ADD CONSTRAINT "NotificationDelivery_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StorefrontEvent" ADD CONSTRAINT "StorefrontEvent_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StorefrontEvent" ADD CONSTRAINT "StorefrontEvent_cartId_fkey" FOREIGN KEY ("cartId") REFERENCES "Cart"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StorefrontEvent" ADD CONSTRAINT "StorefrontEvent_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSegment" ADD CONSTRAINT "CustomerSegment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organizationRole" ADD CONSTRAINT "organizationRole_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written: money invariants Prisma can't express
ALTER TABLE "GiftCard" ADD CONSTRAINT "GiftCard_balance_nonnegative" CHECK ("balance" >= 0 AND "initialValue" >= 0);
ALTER TABLE "GiftCardTransaction" ADD CONSTRAINT "GiftCardTransaction_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "CartAppliedGiftCard" ADD CONSTRAINT "CartAppliedGiftCard_amounts_nonnegative" CHECK ("amountUsed" >= 0 AND "balanceAtApply" >= 0);
