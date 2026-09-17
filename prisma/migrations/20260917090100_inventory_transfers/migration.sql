-- CreateEnum
CREATE TYPE "TransferStatus" AS ENUM ('DRAFT', 'PENDING', 'IN_TRANSIT', 'PARTIALLY_RECEIVED', 'COMPLETED', 'CANCELLED');

-- AlterTable
ALTER TABLE "Store" ADD COLUMN     "nextTransferNumber" INTEGER NOT NULL DEFAULT 1001;

-- CreateTable
CREATE TABLE "InventoryTransfer" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "status" "TransferStatus" NOT NULL DEFAULT 'DRAFT',
    "originLocationId" TEXT NOT NULL,
    "destinationLocationId" TEXT NOT NULL,
    "referenceName" TEXT,
    "note" TEXT,
    "expectedArrivalOn" DATE,
    "shippedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InventoryTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryTransferLineItem" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "transferId" TEXT NOT NULL,
    "inventoryItemId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "variantTitle" TEXT,
    "sku" TEXT,
    "quantity" INTEGER NOT NULL,
    "shippedQuantity" INTEGER NOT NULL DEFAULT 0,
    "receivedQuantity" INTEGER NOT NULL DEFAULT 0,
    "rejectedQuantity" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "InventoryTransferLineItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InventoryTransfer_storeId_status_createdAt_idx" ON "InventoryTransfer"("storeId", "status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "InventoryTransfer_storeId_originLocationId_idx" ON "InventoryTransfer"("storeId", "originLocationId");

-- CreateIndex
CREATE INDEX "InventoryTransfer_storeId_destinationLocationId_idx" ON "InventoryTransfer"("storeId", "destinationLocationId");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryTransfer_storeId_number_key" ON "InventoryTransfer"("storeId", "number");

-- CreateIndex
CREATE INDEX "InventoryTransferLineItem_storeId_idx" ON "InventoryTransferLineItem"("storeId");

-- CreateIndex
CREATE INDEX "InventoryTransferLineItem_inventoryItemId_idx" ON "InventoryTransferLineItem"("inventoryItemId");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryTransferLineItem_transferId_inventoryItemId_key" ON "InventoryTransferLineItem"("transferId", "inventoryItemId");

-- AddForeignKey
ALTER TABLE "InventoryTransfer" ADD CONSTRAINT "InventoryTransfer_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryTransfer" ADD CONSTRAINT "InventoryTransfer_originLocationId_fkey" FOREIGN KEY ("originLocationId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryTransfer" ADD CONSTRAINT "InventoryTransfer_destinationLocationId_fkey" FOREIGN KEY ("destinationLocationId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryTransferLineItem" ADD CONSTRAINT "InventoryTransferLineItem_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryTransferLineItem" ADD CONSTRAINT "InventoryTransferLineItem_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "InventoryTransfer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryTransferLineItem" ADD CONSTRAINT "InventoryTransferLineItem_inventoryItemId_fkey" FOREIGN KEY ("inventoryItemId") REFERENCES "InventoryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ───────────── hand-written: what Prisma's schema language cannot say ─────────────

-- stock moves between two different places, or it is not a transfer
ALTER TABLE "InventoryTransfer"
  ADD CONSTRAINT "InventoryTransfer_locations_differ" CHECK ("originLocationId" <> "destinationLocationId");

-- transfer line quantities can only move in the directions the flow allows
ALTER TABLE "InventoryTransferLineItem"
  ADD CONSTRAINT "InventoryTransferLineItem_quantity_positive" CHECK ("quantity" > 0),
  ADD CONSTRAINT "InventoryTransferLineItem_shipped_within_quantity" CHECK ("shippedQuantity" >= 0 AND "shippedQuantity" <= "quantity"),
  ADD CONSTRAINT "InventoryTransferLineItem_received_within_shipped"
    CHECK ("receivedQuantity" >= 0 AND "rejectedQuantity" >= 0 AND "receivedQuantity" + "rejectedQuantity" <= "shippedQuantity");
