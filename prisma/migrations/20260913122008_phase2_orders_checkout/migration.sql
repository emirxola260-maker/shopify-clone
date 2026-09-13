-- CreateEnum
CREATE TYPE "CustomerState" AS ENUM ('ENABLED', 'INVITED', 'DISABLED', 'DECLINED');

-- CreateEnum
CREATE TYPE "CustomerEmailMarketingState" AS ENUM ('NOT_SUBSCRIBED', 'PENDING', 'SUBSCRIBED', 'UNSUBSCRIBED', 'REDACTED', 'INVALID');

-- CreateEnum
CREATE TYPE "CustomerMarketingOptInLevel" AS ENUM ('SINGLE_OPT_IN', 'CONFIRMED_OPT_IN', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "PaymentProviderKind" AS ENUM ('STRIPE', 'MANUAL');

-- CreateEnum
CREATE TYPE "CaptureMethod" AS ENUM ('AUTOMATIC', 'MANUAL');

-- CreateEnum
CREATE TYPE "StripeWebhookEventStatus" AS ENUM ('RECEIVED', 'PROCESSED', 'FAILED', 'IGNORED');

-- CreateEnum
CREATE TYPE "RecoveryEmailState" AS ENUM ('NOT_SENT', 'SCHEDULED', 'SENT', 'SUPPRESSED');

-- CreateEnum
CREATE TYPE "DeliveryMethodType" AS ENUM ('SHIPPING', 'PICK_UP', 'LOCAL', 'NONE');

-- CreateEnum
CREATE TYPE "OrderFinancialStatus" AS ENUM ('PENDING', 'AUTHORIZED', 'PARTIALLY_PAID', 'PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'VOIDED');

-- CreateEnum
CREATE TYPE "OrderFulfillmentStatus" AS ENUM ('UNFULFILLED', 'PARTIALLY_FULFILLED', 'FULFILLED', 'ON_HOLD', 'SCHEDULED');

-- CreateEnum
CREATE TYPE "OrderCancelReason" AS ENUM ('CUSTOMER', 'DECLINED', 'FRAUD', 'INVENTORY', 'OTHER', 'STAFF');

-- CreateEnum
CREATE TYPE "DiscountApplicationType" AS ENUM ('AUTOMATIC', 'DISCOUNT_CODE', 'MANUAL');

-- CreateEnum
CREATE TYPE "DiscountClass" AS ENUM ('PRODUCT', 'ORDER', 'SHIPPING');

-- CreateEnum
CREATE TYPE "DiscountApplicationAllocationMethod" AS ENUM ('ACROSS', 'EACH');

-- CreateEnum
CREATE TYPE "DiscountApplicationTargetSelection" AS ENUM ('ALL', 'ENTITLED', 'EXPLICIT');

-- CreateEnum
CREATE TYPE "DiscountApplicationTargetType" AS ENUM ('LINE_ITEM', 'SHIPPING_LINE');

-- CreateEnum
CREATE TYPE "PricingValueType" AS ENUM ('PERCENTAGE', 'FIXED_AMOUNT');

-- CreateEnum
CREATE TYPE "OrderTransactionKind" AS ENUM ('AUTHORIZATION', 'CAPTURE', 'SALE', 'VOID', 'REFUND');

-- CreateEnum
CREATE TYPE "OrderTransactionStatus" AS ENUM ('PENDING', 'SUCCESS', 'FAILURE', 'ERROR', 'AWAITING_RESPONSE', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "FulfillmentOrderStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'SCHEDULED', 'ON_HOLD', 'INCOMPLETE', 'CLOSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "FulfillmentHoldReason" AS ENUM ('AWAITING_PAYMENT', 'INVENTORY_OUT_OF_STOCK', 'INCORRECT_ADDRESS', 'HIGH_RISK_OF_FRAUD', 'OTHER');

-- CreateEnum
CREATE TYPE "FulfillmentStatus" AS ENUM ('SUCCESS', 'CANCELLED', 'ERROR', 'FAILURE');

-- CreateEnum
CREATE TYPE "FulfillmentDisplayStatus" AS ENUM ('FULFILLED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'ATTEMPTED_DELIVERY', 'DELIVERED', 'READY_FOR_PICKUP', 'PICKED_UP', 'FAILURE', 'CANCELED');

-- CreateEnum
CREATE TYPE "FulfillmentEventStatus" AS ENUM ('CONFIRMED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'ATTEMPTED_DELIVERY', 'DELIVERED', 'READY_FOR_PICKUP', 'PICKED_UP', 'FAILURE');

-- CreateEnum
CREATE TYPE "RefundLineItemRestockType" AS ENUM ('CANCEL', 'RETURN', 'NO_RESTOCK');

-- CreateEnum
CREATE TYPE "OrderAdjustmentKind" AS ENUM ('REFUND_DISCREPANCY', 'SHIPPING_REFUND');

-- CreateEnum
CREATE TYPE "DraftOrderStatus" AS ENUM ('OPEN', 'INVOICE_SENT', 'COMPLETED');

-- CreateEnum
CREATE TYPE "DiscountMethod" AS ENUM ('CODE', 'AUTOMATIC');

-- CreateEnum
CREATE TYPE "DiscountType" AS ENUM ('BASIC', 'BXGY', 'FREE_SHIPPING');

-- CreateEnum
CREATE TYPE "DiscountItemsType" AS ENUM ('ALL', 'PRODUCTS', 'COLLECTIONS');

-- CreateEnum
CREATE TYPE "DiscountCustomerSelectionType" AS ENUM ('ALL', 'CUSTOMERS');

-- CreateEnum
CREATE TYPE "DiscountMinimumRequirementType" AS ENUM ('NONE', 'SUBTOTAL', 'QUANTITY');

-- CreateEnum
CREATE TYPE "DiscountCustomerBuysValueType" AS ENUM ('QUANTITY', 'PURCHASE_AMOUNT');

-- CreateEnum
CREATE TYPE "DiscountDestinationSelectionType" AS ENUM ('ALL', 'COUNTRIES');

-- CreateEnum
CREATE TYPE "DiscountItemRole" AS ENUM ('CUSTOMER_GETS', 'CUSTOMER_BUYS');

-- CreateEnum
CREATE TYPE "DeliveryConditionField" AS ENUM ('TOTAL_PRICE', 'TOTAL_WEIGHT');

-- CreateEnum
CREATE TYPE "DeliveryConditionOperator" AS ENUM ('GREATER_THAN_OR_EQUAL_TO', 'LESS_THAN_OR_EQUAL_TO');

-- AlterTable
ALTER TABLE "Cart" ADD COLUMN     "acceptsMarketing" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "billingAddressId" TEXT,
ADD COLUMN     "billingSameAsShipping" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "checkoutStartedAt" TIMESTAMP(3),
ADD COLUMN     "countryCode" CHAR(2),
ADD COLUMN     "customerId" TEXT,
ADD COLUMN     "customerLocale" TEXT,
ADD COLUMN     "draftOrderId" TEXT,
ADD COLUMN     "landingSite" TEXT,
ADD COLUMN     "paymentProviderId" TEXT,
ADD COLUMN     "paymentStartedAt" TIMESTAMP(3),
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "pickupLocationId" TEXT,
ADD COLUMN     "pricingHash" TEXT,
ADD COLUMN     "pricingSnapshot" JSONB,
ADD COLUMN     "recoveredAt" TIMESTAMP(3),
ADD COLUMN     "recoveryEmailSentAt" TIMESTAMP(3),
ADD COLUMN     "recoveryEmailState" "RecoveryEmailState" NOT NULL DEFAULT 'NOT_SENT',
ADD COLUMN     "recoveryToken" TEXT,
ADD COLUMN     "referringSite" TEXT,
ADD COLUMN     "selectedDeliveryHandle" TEXT,
ADD COLUMN     "selectedDeliveryMethodType" "DeliveryMethodType",
ADD COLUMN     "selectedDeliveryPrice" INTEGER,
ADD COLUMN     "selectedDeliveryTitle" TEXT,
ADD COLUMN     "shippingAddressId" TEXT,
ADD COLUMN     "stripePaymentIntentId" TEXT,
ADD COLUMN     "stripePaymentIntentStatus" TEXT,
ADD COLUMN     "subtotalAmount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "totalAmount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "totalDiscountAmount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "totalShippingAmount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "totalTaxAmount" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "ProductVariant" ADD COLUMN     "deliveryProfileId" TEXT;

-- CreateTable
CREATE TABLE "Customer" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "userId" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "firstName" TEXT,
    "lastName" TEXT,
    "state" "CustomerState" NOT NULL DEFAULT 'ENABLED',
    "verifiedEmail" BOOLEAN NOT NULL DEFAULT false,
    "locale" TEXT,
    "note" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "taxExempt" BOOLEAN NOT NULL DEFAULT false,
    "emailMarketingState" "CustomerEmailMarketingState" NOT NULL DEFAULT 'NOT_SUBSCRIBED',
    "emailMarketingOptInLevel" "CustomerMarketingOptInLevel" NOT NULL DEFAULT 'UNKNOWN',
    "emailMarketingUpdatedAt" TIMESTAMP(3),
    "defaultAddressId" TEXT,
    "numberOfOrders" INTEGER NOT NULL DEFAULT 0,
    "amountSpent" INTEGER NOT NULL DEFAULT 0,
    "lastOrderId" TEXT,
    "lastOrderAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Customer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerAddress" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "firstName" TEXT,
    "lastName" TEXT,
    "company" TEXT,
    "address1" TEXT,
    "address2" TEXT,
    "city" TEXT,
    "province" TEXT,
    "provinceCode" TEXT,
    "country" TEXT,
    "countryCode" CHAR(2),
    "zip" TEXT,
    "phone" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerAddress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MailingAddress" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "firstName" TEXT,
    "lastName" TEXT,
    "company" TEXT,
    "address1" TEXT,
    "address2" TEXT,
    "city" TEXT,
    "province" TEXT,
    "provinceCode" TEXT,
    "country" TEXT,
    "countryCode" CHAR(2),
    "zip" TEXT,
    "phone" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailingAddress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentProvider" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "kind" "PaymentProviderKind" NOT NULL,
    "handle" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "instructions" TEXT,
    "additionalDetails" TEXT,
    "captureMethod" "CaptureMethod" NOT NULL DEFAULT 'AUTOMATIC',
    "stripeAccountId" TEXT,
    "stripeLivemode" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentProvider_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StripeWebhookEvent" (
    "id" TEXT NOT NULL,
    "storeId" TEXT,
    "stripeAccountId" TEXT,
    "type" TEXT NOT NULL,
    "livemode" BOOLEAN NOT NULL,
    "apiVersion" TEXT,
    "payload" JSONB NOT NULL,
    "status" "StripeWebhookEventStatus" NOT NULL DEFAULT 'RECEIVED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "orderId" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "StripeWebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CartDiscountCode" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "cartId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "applicable" BOOLEAN NOT NULL DEFAULT false,
    "discountId" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CartDiscountCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryReservation" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "inventoryItemId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "cartId" TEXT,
    "draftOrderId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Order" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "confirmationNumber" TEXT,
    "statusPageToken" TEXT NOT NULL,
    "customerId" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "customerLocale" TEXT,
    "customerAcceptsMarketing" BOOLEAN NOT NULL DEFAULT false,
    "billingAddressId" TEXT,
    "shippingAddressId" TEXT,
    "currencyCode" CHAR(3) NOT NULL,
    "financialStatus" "OrderFinancialStatus" NOT NULL,
    "fulfillmentStatus" "OrderFulfillmentStatus" NOT NULL DEFAULT 'UNFULFILLED',
    "test" BOOLEAN NOT NULL DEFAULT false,
    "taxesIncluded" BOOLEAN NOT NULL,
    "taxExempt" BOOLEAN NOT NULL DEFAULT false,
    "requiresShipping" BOOLEAN NOT NULL,
    "totalLineItemsPrice" INTEGER NOT NULL,
    "subtotalPrice" INTEGER NOT NULL,
    "totalDiscounts" INTEGER NOT NULL,
    "cartDiscountAmount" INTEGER NOT NULL,
    "totalShippingPrice" INTEGER NOT NULL,
    "totalTax" INTEGER NOT NULL,
    "totalPrice" INTEGER NOT NULL,
    "totalWeightGrams" INTEGER NOT NULL DEFAULT 0,
    "currentSubtotalPrice" INTEGER NOT NULL,
    "currentTotalDiscounts" INTEGER NOT NULL,
    "currentShippingPrice" INTEGER NOT NULL,
    "currentTotalTax" INTEGER NOT NULL,
    "currentTotalPrice" INTEGER NOT NULL,
    "totalReceived" INTEGER NOT NULL DEFAULT 0,
    "totalRefunded" INTEGER NOT NULL DEFAULT 0,
    "totalRefundedShipping" INTEGER NOT NULL DEFAULT 0,
    "totalCapturable" INTEGER NOT NULL DEFAULT 0,
    "totalOutstanding" INTEGER NOT NULL,
    "netPayment" INTEGER NOT NULL DEFAULT 0,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" "OrderCancelReason",
    "cancellationStaffNote" TEXT,
    "closedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),
    "note" TEXT,
    "customAttributes" JSONB NOT NULL DEFAULT '[]',
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sourceName" TEXT NOT NULL DEFAULT 'web',
    "landingSite" TEXT,
    "referringSite" TEXT,
    "clientIp" TEXT,
    "paymentGatewayNames" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "cartId" TEXT,
    "draftOrderId" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LineItem" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "variantId" TEXT,
    "productId" TEXT,
    "title" TEXT NOT NULL,
    "variantTitle" TEXT,
    "name" TEXT NOT NULL,
    "sku" TEXT,
    "vendor" TEXT,
    "imageUrl" TEXT,
    "quantity" INTEGER NOT NULL,
    "currentQuantity" INTEGER NOT NULL,
    "refundedQuantity" INTEGER NOT NULL DEFAULT 0,
    "fulfilledQuantity" INTEGER NOT NULL DEFAULT 0,
    "originalUnitPrice" INTEGER NOT NULL,
    "originalTotal" INTEGER NOT NULL,
    "totalDiscount" INTEGER NOT NULL DEFAULT 0,
    "discountedTotal" INTEGER NOT NULL,
    "taxable" BOOLEAN NOT NULL DEFAULT true,
    "requiresShipping" BOOLEAN NOT NULL DEFAULT true,
    "weightGrams" INTEGER NOT NULL DEFAULT 0,
    "customAttributes" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LineItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaxLine" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "lineItemId" TEXT,
    "shippingLineId" TEXT,
    "title" TEXT NOT NULL,
    "ratePpm" INTEGER NOT NULL,
    "price" INTEGER NOT NULL,
    "taxRateId" TEXT,

    CONSTRAINT "TaxLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShippingLine" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "code" TEXT,
    "source" TEXT NOT NULL DEFAULT 'platform',
    "custom" BOOLEAN NOT NULL DEFAULT false,
    "shippingRateHandle" TEXT,
    "deliveryMethodType" "DeliveryMethodType" NOT NULL DEFAULT 'SHIPPING',
    "pickupLocationId" TEXT,
    "originalPrice" INTEGER NOT NULL,
    "discountedPrice" INTEGER NOT NULL,
    "currentDiscountedPrice" INTEGER NOT NULL,

    CONSTRAINT "ShippingLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DiscountApplication" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "index" INTEGER NOT NULL,
    "type" "DiscountApplicationType" NOT NULL,
    "discountId" TEXT,
    "title" TEXT,
    "code" TEXT,
    "description" TEXT,
    "discountClass" "DiscountClass" NOT NULL,
    "allocationMethod" "DiscountApplicationAllocationMethod" NOT NULL,
    "targetSelection" "DiscountApplicationTargetSelection" NOT NULL,
    "targetType" "DiscountApplicationTargetType" NOT NULL,
    "valueType" "PricingValueType" NOT NULL,
    "percentageBps" INTEGER,
    "amount" INTEGER,
    "totalAllocated" INTEGER NOT NULL,

    CONSTRAINT "DiscountApplication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DiscountAllocation" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "discountApplicationId" TEXT NOT NULL,
    "lineItemId" TEXT,
    "shippingLineId" TEXT,
    "allocatedAmount" INTEGER NOT NULL,
    "refundedAmount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "DiscountAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderTransaction" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "parentTransactionId" TEXT,
    "kind" "OrderTransactionKind" NOT NULL,
    "status" "OrderTransactionStatus" NOT NULL,
    "amount" INTEGER NOT NULL,
    "currencyCode" CHAR(3) NOT NULL,
    "gateway" TEXT NOT NULL,
    "formattedGateway" TEXT NOT NULL,
    "manualPaymentGateway" BOOLEAN NOT NULL DEFAULT false,
    "paymentProviderId" TEXT,
    "refundId" TEXT,
    "stripePaymentIntentId" TEXT,
    "stripeChargeId" TEXT,
    "stripeBalanceTransactionId" TEXT,
    "stripeRefundId" TEXT,
    "paymentDetails" JSONB,
    "accountNumber" TEXT,
    "authorizationExpiresAt" TIMESTAMP(3),
    "errorCode" TEXT,
    "message" TEXT,
    "test" BOOLEAN NOT NULL DEFAULT false,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FulfillmentOrder" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "status" "FulfillmentOrderStatus" NOT NULL DEFAULT 'OPEN',
    "assignedLocationId" TEXT NOT NULL,
    "destinationId" TEXT,
    "deliveryMethodType" "DeliveryMethodType" NOT NULL DEFAULT 'SHIPPING',
    "deliveryMethodName" TEXT,
    "fulfillAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FulfillmentOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FulfillmentOrderLineItem" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "fulfillmentOrderId" TEXT NOT NULL,
    "lineItemId" TEXT NOT NULL,
    "inventoryItemId" TEXT,
    "totalQuantity" INTEGER NOT NULL,
    "remainingQuantity" INTEGER NOT NULL,

    CONSTRAINT "FulfillmentOrderLineItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FulfillmentHold" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "fulfillmentOrderId" TEXT NOT NULL,
    "reason" "FulfillmentHoldReason" NOT NULL,
    "reasonNotes" TEXT,
    "releasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FulfillmentHold_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Fulfillment" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "fulfillmentOrderId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "FulfillmentStatus" NOT NULL DEFAULT 'SUCCESS',
    "displayStatus" "FulfillmentDisplayStatus" NOT NULL DEFAULT 'FULFILLED',
    "notifyCustomer" BOOLEAN NOT NULL DEFAULT true,
    "totalQuantity" INTEGER NOT NULL,
    "deliveredAt" TIMESTAMP(3),
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Fulfillment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FulfillmentLineItem" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "fulfillmentId" TEXT NOT NULL,
    "lineItemId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "FulfillmentLineItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FulfillmentTrackingInfo" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "fulfillmentId" TEXT NOT NULL,
    "company" TEXT,
    "number" TEXT,
    "url" TEXT,

    CONSTRAINT "FulfillmentTrackingInfo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FulfillmentEvent" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "fulfillmentId" TEXT NOT NULL,
    "status" "FulfillmentEventStatus" NOT NULL,
    "happenedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "message" TEXT,
    "city" TEXT,
    "country" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FulfillmentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Refund" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "note" TEXT,
    "notifyCustomer" BOOLEAN NOT NULL DEFAULT true,
    "totalRefunded" INTEGER NOT NULL DEFAULT 0,
    "processedAt" TIMESTAMP(3),
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Refund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundLineItem" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "lineItemId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "restockType" "RefundLineItemRestockType" NOT NULL,
    "restocked" BOOLEAN NOT NULL DEFAULT false,
    "locationId" TEXT,
    "price" INTEGER NOT NULL,
    "subtotal" INTEGER NOT NULL,
    "totalTax" INTEGER NOT NULL,

    CONSTRAINT "RefundLineItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundShippingLine" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "shippingLineId" TEXT NOT NULL,
    "subtotalAmount" INTEGER NOT NULL,
    "taxAmount" INTEGER NOT NULL,

    CONSTRAINT "RefundShippingLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderAdjustment" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "kind" "OrderAdjustmentKind" NOT NULL,
    "amount" INTEGER NOT NULL,
    "taxAmount" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DraftOrder" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "status" "DraftOrderStatus" NOT NULL DEFAULT 'OPEN',
    "customerId" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "note" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "billingAddressId" TEXT,
    "shippingAddressId" TEXT,
    "taxExempt" BOOLEAN NOT NULL DEFAULT false,
    "appliedDiscountTitle" TEXT,
    "appliedDiscountValueType" "PricingValueType",
    "appliedDiscountValue" INTEGER,
    "shippingLineTitle" TEXT,
    "shippingLinePrice" INTEGER,
    "currencyCode" CHAR(3) NOT NULL,
    "invoiceToken" TEXT NOT NULL,
    "invoiceSentAt" TIMESTAMP(3),
    "reserveInventoryUntil" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DraftOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DraftOrderLineItem" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "draftOrderId" TEXT NOT NULL,
    "variantId" TEXT,
    "custom" BOOLEAN NOT NULL DEFAULT false,
    "title" TEXT NOT NULL,
    "variantTitle" TEXT,
    "sku" TEXT,
    "quantity" INTEGER NOT NULL,
    "originalUnitPrice" INTEGER NOT NULL,
    "appliedDiscountTitle" TEXT,
    "appliedDiscountValueType" "PricingValueType",
    "appliedDiscountValue" INTEGER,
    "taxable" BOOLEAN NOT NULL DEFAULT true,
    "requiresShipping" BOOLEAN NOT NULL DEFAULT true,
    "weightGrams" INTEGER NOT NULL DEFAULT 0,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "DraftOrderLineItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Discount" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "method" "DiscountMethod" NOT NULL,
    "type" "DiscountType" NOT NULL,
    "discountClass" "DiscountClass" NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endsAt" TIMESTAMP(3),
    "usageLimit" INTEGER,
    "usageCount" INTEGER NOT NULL DEFAULT 0,
    "appliesOncePerCustomer" BOOLEAN NOT NULL DEFAULT false,
    "usesPerOrderLimit" INTEGER,
    "combinesWithOrderDiscounts" BOOLEAN NOT NULL DEFAULT false,
    "combinesWithProductDiscounts" BOOLEAN NOT NULL DEFAULT false,
    "combinesWithShippingDiscounts" BOOLEAN NOT NULL DEFAULT false,
    "customerSelectionType" "DiscountCustomerSelectionType" NOT NULL DEFAULT 'ALL',
    "minimumRequirementType" "DiscountMinimumRequirementType" NOT NULL DEFAULT 'NONE',
    "minimumSubtotal" INTEGER,
    "minimumQuantity" INTEGER,
    "customerGetsItemsType" "DiscountItemsType" NOT NULL DEFAULT 'ALL',
    "valueType" "PricingValueType",
    "percentageBps" INTEGER,
    "amount" INTEGER,
    "appliesOnEachItem" BOOLEAN NOT NULL DEFAULT false,
    "customerGetsQuantity" INTEGER,
    "customerBuysItemsType" "DiscountItemsType",
    "customerBuysValueType" "DiscountCustomerBuysValueType",
    "customerBuysQuantity" INTEGER,
    "customerBuysAmount" INTEGER,
    "maximumShippingPrice" INTEGER,
    "destinationSelectionType" "DiscountDestinationSelectionType" NOT NULL DEFAULT 'ALL',
    "destinationCountryCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "totalSales" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Discount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DiscountRedeemCode" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "discountId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "codeNormalized" TEXT NOT NULL,
    "usageCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DiscountRedeemCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DiscountItem" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "discountId" TEXT NOT NULL,
    "role" "DiscountItemRole" NOT NULL,
    "productId" TEXT,
    "variantId" TEXT,
    "collectionId" TEXT,

    CONSTRAINT "DiscountItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DiscountCustomer" (
    "storeId" TEXT NOT NULL,
    "discountId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,

    CONSTRAINT "DiscountCustomer_pkey" PRIMARY KEY ("discountId","customerId")
);

-- CreateTable
CREATE TABLE "DiscountUsage" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "discountId" TEXT NOT NULL,
    "redeemCodeId" TEXT,
    "orderId" TEXT NOT NULL,
    "customerId" TEXT,
    "email" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DiscountUsage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryProfile" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryLocationGroup" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeliveryLocationGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryLocationGroupLocation" (
    "storeId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,

    CONSTRAINT "DeliveryLocationGroupLocation_pkey" PRIMARY KEY ("groupId","locationId")
);

-- CreateTable
CREATE TABLE "DeliveryZone" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "locationGroupId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "DeliveryZone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryZoneCountry" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "zoneId" TEXT NOT NULL,
    "countryCode" CHAR(2),
    "restOfWorld" BOOLEAN NOT NULL DEFAULT false,
    "provinceCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "DeliveryZoneCountry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryMethodDefinition" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "zoneId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "price" INTEGER NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryMethodDefinition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryCondition" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "methodDefinitionId" TEXT NOT NULL,
    "field" "DeliveryConditionField" NOT NULL,
    "operator" "DeliveryConditionOperator" NOT NULL,
    "criteriaAmount" INTEGER,
    "criteriaWeightGrams" INTEGER,

    CONSTRAINT "DeliveryCondition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaxRate" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "countryCode" CHAR(2) NOT NULL,
    "provinceCode" TEXT,
    "title" TEXT NOT NULL,
    "ratePpm" INTEGER NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TaxRate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaxOverride" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "collectionId" TEXT,
    "isShipping" BOOLEAN NOT NULL DEFAULT false,
    "countryCode" CHAR(2) NOT NULL,
    "provinceCode" TEXT,
    "ratePpm" INTEGER NOT NULL,

    CONSTRAINT "TaxOverride_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Customer_defaultAddressId_key" ON "Customer"("defaultAddressId");

-- CreateIndex
CREATE INDEX "Customer_storeId_lastName_firstName_idx" ON "Customer"("storeId", "lastName", "firstName");

-- CreateIndex
CREATE INDEX "Customer_storeId_createdAt_idx" ON "Customer"("storeId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Customer_tags_idx" ON "Customer" USING GIN ("tags");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_storeId_email_key" ON "Customer"("storeId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_storeId_phone_key" ON "Customer"("storeId", "phone");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_storeId_userId_key" ON "Customer"("storeId", "userId");

-- CreateIndex
CREATE INDEX "CustomerAddress_customerId_idx" ON "CustomerAddress"("customerId");

-- CreateIndex
CREATE INDEX "CustomerAddress_storeId_idx" ON "CustomerAddress"("storeId");

-- CreateIndex
CREATE INDEX "MailingAddress_storeId_idx" ON "MailingAddress"("storeId");

-- CreateIndex
CREATE INDEX "PaymentProvider_storeId_enabled_position_idx" ON "PaymentProvider"("storeId", "enabled", "position");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentProvider_storeId_handle_key" ON "PaymentProvider"("storeId", "handle");

-- CreateIndex
CREATE INDEX "StripeWebhookEvent_status_receivedAt_idx" ON "StripeWebhookEvent"("status", "receivedAt");

-- CreateIndex
CREATE INDEX "StripeWebhookEvent_type_receivedAt_idx" ON "StripeWebhookEvent"("type", "receivedAt");

-- CreateIndex
CREATE INDEX "StripeWebhookEvent_storeId_idx" ON "StripeWebhookEvent"("storeId");

-- CreateIndex
CREATE INDEX "CartDiscountCode_storeId_idx" ON "CartDiscountCode"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "CartDiscountCode_cartId_code_key" ON "CartDiscountCode"("cartId", "code");

-- CreateIndex
CREATE INDEX "InventoryReservation_storeId_expiresAt_idx" ON "InventoryReservation"("storeId", "expiresAt");

-- CreateIndex
CREATE INDEX "InventoryReservation_cartId_idx" ON "InventoryReservation"("cartId");

-- CreateIndex
CREATE INDEX "InventoryReservation_inventoryItemId_locationId_idx" ON "InventoryReservation"("inventoryItemId", "locationId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_statusPageToken_key" ON "Order"("statusPageToken");

-- CreateIndex
CREATE UNIQUE INDEX "Order_cartId_key" ON "Order"("cartId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_draftOrderId_key" ON "Order"("draftOrderId");

-- CreateIndex
CREATE INDEX "Order_storeId_createdAt_idx" ON "Order"("storeId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Order_storeId_customerId_createdAt_idx" ON "Order"("storeId", "customerId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Order_storeId_financialStatus_idx" ON "Order"("storeId", "financialStatus");

-- CreateIndex
CREATE INDEX "Order_storeId_fulfillmentStatus_idx" ON "Order"("storeId", "fulfillmentStatus");

-- CreateIndex
CREATE INDEX "Order_storeId_email_idx" ON "Order"("storeId", "email");

-- CreateIndex
CREATE INDEX "Order_tags_idx" ON "Order" USING GIN ("tags");

-- CreateIndex
CREATE UNIQUE INDEX "Order_storeId_number_key" ON "Order"("storeId", "number");

-- CreateIndex
CREATE INDEX "LineItem_orderId_idx" ON "LineItem"("orderId");

-- CreateIndex
CREATE INDEX "LineItem_storeId_variantId_idx" ON "LineItem"("storeId", "variantId");

-- CreateIndex
CREATE INDEX "LineItem_storeId_productId_idx" ON "LineItem"("storeId", "productId");

-- CreateIndex
CREATE INDEX "TaxLine_orderId_idx" ON "TaxLine"("orderId");

-- CreateIndex
CREATE INDEX "TaxLine_lineItemId_idx" ON "TaxLine"("lineItemId");

-- CreateIndex
CREATE INDEX "TaxLine_shippingLineId_idx" ON "TaxLine"("shippingLineId");

-- CreateIndex
CREATE INDEX "TaxLine_storeId_idx" ON "TaxLine"("storeId");

-- CreateIndex
CREATE INDEX "ShippingLine_orderId_idx" ON "ShippingLine"("orderId");

-- CreateIndex
CREATE INDEX "ShippingLine_storeId_idx" ON "ShippingLine"("storeId");

-- CreateIndex
CREATE INDEX "DiscountApplication_storeId_discountId_idx" ON "DiscountApplication"("storeId", "discountId");

-- CreateIndex
CREATE UNIQUE INDEX "DiscountApplication_orderId_index_key" ON "DiscountApplication"("orderId", "index");

-- CreateIndex
CREATE INDEX "DiscountAllocation_lineItemId_idx" ON "DiscountAllocation"("lineItemId");

-- CreateIndex
CREATE INDEX "DiscountAllocation_storeId_idx" ON "DiscountAllocation"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "DiscountAllocation_discountApplicationId_lineItemId_key" ON "DiscountAllocation"("discountApplicationId", "lineItemId");

-- CreateIndex
CREATE UNIQUE INDEX "DiscountAllocation_discountApplicationId_shippingLineId_key" ON "DiscountAllocation"("discountApplicationId", "shippingLineId");

-- CreateIndex
CREATE UNIQUE INDEX "OrderTransaction_stripeRefundId_key" ON "OrderTransaction"("stripeRefundId");

-- CreateIndex
CREATE INDEX "OrderTransaction_orderId_createdAt_idx" ON "OrderTransaction"("orderId", "createdAt");

-- CreateIndex
CREATE INDEX "OrderTransaction_storeId_kind_status_idx" ON "OrderTransaction"("storeId", "kind", "status");

-- CreateIndex
CREATE INDEX "OrderTransaction_stripePaymentIntentId_idx" ON "OrderTransaction"("stripePaymentIntentId");

-- CreateIndex
CREATE INDEX "FulfillmentOrder_orderId_idx" ON "FulfillmentOrder"("orderId");

-- CreateIndex
CREATE INDEX "FulfillmentOrder_storeId_status_idx" ON "FulfillmentOrder"("storeId", "status");

-- CreateIndex
CREATE INDEX "FulfillmentOrderLineItem_storeId_idx" ON "FulfillmentOrderLineItem"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "FulfillmentOrderLineItem_fulfillmentOrderId_lineItemId_key" ON "FulfillmentOrderLineItem"("fulfillmentOrderId", "lineItemId");

-- CreateIndex
CREATE INDEX "FulfillmentHold_fulfillmentOrderId_releasedAt_idx" ON "FulfillmentHold"("fulfillmentOrderId", "releasedAt");

-- CreateIndex
CREATE INDEX "FulfillmentHold_storeId_idx" ON "FulfillmentHold"("storeId");

-- CreateIndex
CREATE INDEX "Fulfillment_orderId_idx" ON "Fulfillment"("orderId");

-- CreateIndex
CREATE INDEX "Fulfillment_storeId_createdAt_idx" ON "Fulfillment"("storeId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "FulfillmentLineItem_storeId_idx" ON "FulfillmentLineItem"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "FulfillmentLineItem_fulfillmentId_lineItemId_key" ON "FulfillmentLineItem"("fulfillmentId", "lineItemId");

-- CreateIndex
CREATE INDEX "FulfillmentTrackingInfo_fulfillmentId_idx" ON "FulfillmentTrackingInfo"("fulfillmentId");

-- CreateIndex
CREATE INDEX "FulfillmentTrackingInfo_storeId_idx" ON "FulfillmentTrackingInfo"("storeId");

-- CreateIndex
CREATE INDEX "FulfillmentEvent_fulfillmentId_happenedAt_idx" ON "FulfillmentEvent"("fulfillmentId", "happenedAt");

-- CreateIndex
CREATE INDEX "FulfillmentEvent_storeId_idx" ON "FulfillmentEvent"("storeId");

-- CreateIndex
CREATE INDEX "Refund_orderId_idx" ON "Refund"("orderId");

-- CreateIndex
CREATE INDEX "Refund_storeId_createdAt_idx" ON "Refund"("storeId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "RefundLineItem_storeId_idx" ON "RefundLineItem"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "RefundLineItem_refundId_lineItemId_key" ON "RefundLineItem"("refundId", "lineItemId");

-- CreateIndex
CREATE INDEX "RefundShippingLine_storeId_idx" ON "RefundShippingLine"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "RefundShippingLine_refundId_shippingLineId_key" ON "RefundShippingLine"("refundId", "shippingLineId");

-- CreateIndex
CREATE INDEX "OrderAdjustment_refundId_idx" ON "OrderAdjustment"("refundId");

-- CreateIndex
CREATE INDEX "OrderAdjustment_storeId_idx" ON "OrderAdjustment"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "DraftOrder_invoiceToken_key" ON "DraftOrder"("invoiceToken");

-- CreateIndex
CREATE INDEX "DraftOrder_storeId_status_updatedAt_idx" ON "DraftOrder"("storeId", "status", "updatedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "DraftOrder_storeId_number_key" ON "DraftOrder"("storeId", "number");

-- CreateIndex
CREATE INDEX "DraftOrderLineItem_draftOrderId_idx" ON "DraftOrderLineItem"("draftOrderId");

-- CreateIndex
CREATE INDEX "DraftOrderLineItem_storeId_idx" ON "DraftOrderLineItem"("storeId");

-- CreateIndex
CREATE INDEX "Discount_storeId_method_startsAt_endsAt_idx" ON "Discount"("storeId", "method", "startsAt", "endsAt");

-- CreateIndex
CREATE INDEX "Discount_storeId_updatedAt_idx" ON "Discount"("storeId", "updatedAt" DESC);

-- CreateIndex
CREATE INDEX "DiscountRedeemCode_discountId_idx" ON "DiscountRedeemCode"("discountId");

-- CreateIndex
CREATE UNIQUE INDEX "DiscountRedeemCode_storeId_codeNormalized_key" ON "DiscountRedeemCode"("storeId", "codeNormalized");

-- CreateIndex
CREATE INDEX "DiscountItem_productId_idx" ON "DiscountItem"("productId");

-- CreateIndex
CREATE INDEX "DiscountItem_variantId_idx" ON "DiscountItem"("variantId");

-- CreateIndex
CREATE INDEX "DiscountItem_collectionId_idx" ON "DiscountItem"("collectionId");

-- CreateIndex
CREATE INDEX "DiscountItem_storeId_idx" ON "DiscountItem"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "DiscountItem_discountId_role_productId_key" ON "DiscountItem"("discountId", "role", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "DiscountItem_discountId_role_variantId_key" ON "DiscountItem"("discountId", "role", "variantId");

-- CreateIndex
CREATE UNIQUE INDEX "DiscountItem_discountId_role_collectionId_key" ON "DiscountItem"("discountId", "role", "collectionId");

-- CreateIndex
CREATE INDEX "DiscountCustomer_customerId_idx" ON "DiscountCustomer"("customerId");

-- CreateIndex
CREATE INDEX "DiscountCustomer_storeId_idx" ON "DiscountCustomer"("storeId");

-- CreateIndex
CREATE INDEX "DiscountUsage_discountId_customerId_idx" ON "DiscountUsage"("discountId", "customerId");

-- CreateIndex
CREATE INDEX "DiscountUsage_discountId_email_idx" ON "DiscountUsage"("discountId", "email");

-- CreateIndex
CREATE INDEX "DiscountUsage_storeId_idx" ON "DiscountUsage"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "DiscountUsage_discountId_orderId_key" ON "DiscountUsage"("discountId", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryProfile_storeId_name_key" ON "DeliveryProfile"("storeId", "name");

-- CreateIndex
CREATE INDEX "DeliveryLocationGroup_profileId_idx" ON "DeliveryLocationGroup"("profileId");

-- CreateIndex
CREATE INDEX "DeliveryLocationGroup_storeId_idx" ON "DeliveryLocationGroup"("storeId");

-- CreateIndex
CREATE INDEX "DeliveryLocationGroupLocation_storeId_idx" ON "DeliveryLocationGroupLocation"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryLocationGroupLocation_profileId_locationId_key" ON "DeliveryLocationGroupLocation"("profileId", "locationId");

-- CreateIndex
CREATE INDEX "DeliveryZone_locationGroupId_idx" ON "DeliveryZone"("locationGroupId");

-- CreateIndex
CREATE INDEX "DeliveryZone_storeId_idx" ON "DeliveryZone"("storeId");

-- CreateIndex
CREATE INDEX "DeliveryZoneCountry_storeId_idx" ON "DeliveryZoneCountry"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryZoneCountry_zoneId_countryCode_key" ON "DeliveryZoneCountry"("zoneId", "countryCode");

-- CreateIndex
CREATE INDEX "DeliveryMethodDefinition_zoneId_active_position_idx" ON "DeliveryMethodDefinition"("zoneId", "active", "position");

-- CreateIndex
CREATE INDEX "DeliveryMethodDefinition_storeId_idx" ON "DeliveryMethodDefinition"("storeId");

-- CreateIndex
CREATE INDEX "DeliveryCondition_methodDefinitionId_idx" ON "DeliveryCondition"("methodDefinitionId");

-- CreateIndex
CREATE INDEX "DeliveryCondition_storeId_idx" ON "DeliveryCondition"("storeId");

-- CreateIndex
CREATE INDEX "TaxRate_storeId_countryCode_provinceCode_idx" ON "TaxRate"("storeId", "countryCode", "provinceCode");

-- CreateIndex
CREATE UNIQUE INDEX "TaxRate_storeId_countryCode_provinceCode_title_key" ON "TaxRate"("storeId", "countryCode", "provinceCode", "title");

-- CreateIndex
CREATE INDEX "TaxOverride_storeId_countryCode_provinceCode_idx" ON "TaxOverride"("storeId", "countryCode", "provinceCode");

-- CreateIndex
CREATE INDEX "TaxOverride_collectionId_idx" ON "TaxOverride"("collectionId");

-- CreateIndex
CREATE UNIQUE INDEX "Cart_stripePaymentIntentId_key" ON "Cart"("stripePaymentIntentId");

-- CreateIndex
CREATE UNIQUE INDEX "Cart_recoveryToken_key" ON "Cart"("recoveryToken");

-- CreateIndex
CREATE INDEX "Cart_storeId_status_checkoutStartedAt_idx" ON "Cart"("storeId", "status", "checkoutStartedAt");

-- AddForeignKey
ALTER TABLE "ProductVariant" ADD CONSTRAINT "ProductVariant_deliveryProfileId_fkey" FOREIGN KEY ("deliveryProfileId") REFERENCES "DeliveryProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Cart" ADD CONSTRAINT "Cart_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Cart" ADD CONSTRAINT "Cart_billingAddressId_fkey" FOREIGN KEY ("billingAddressId") REFERENCES "MailingAddress"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Cart" ADD CONSTRAINT "Cart_shippingAddressId_fkey" FOREIGN KEY ("shippingAddressId") REFERENCES "MailingAddress"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Cart" ADD CONSTRAINT "Cart_pickupLocationId_fkey" FOREIGN KEY ("pickupLocationId") REFERENCES "Location"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Cart" ADD CONSTRAINT "Cart_paymentProviderId_fkey" FOREIGN KEY ("paymentProviderId") REFERENCES "PaymentProvider"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Cart" ADD CONSTRAINT "Cart_draftOrderId_fkey" FOREIGN KEY ("draftOrderId") REFERENCES "DraftOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_defaultAddressId_fkey" FOREIGN KEY ("defaultAddressId") REFERENCES "CustomerAddress"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerAddress" ADD CONSTRAINT "CustomerAddress_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerAddress" ADD CONSTRAINT "CustomerAddress_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailingAddress" ADD CONSTRAINT "MailingAddress_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentProvider" ADD CONSTRAINT "PaymentProvider_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StripeWebhookEvent" ADD CONSTRAINT "StripeWebhookEvent_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CartDiscountCode" ADD CONSTRAINT "CartDiscountCode_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CartDiscountCode" ADD CONSTRAINT "CartDiscountCode_cartId_fkey" FOREIGN KEY ("cartId") REFERENCES "Cart"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_inventoryItemId_fkey" FOREIGN KEY ("inventoryItemId") REFERENCES "InventoryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_cartId_fkey" FOREIGN KEY ("cartId") REFERENCES "Cart"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_draftOrderId_fkey" FOREIGN KEY ("draftOrderId") REFERENCES "DraftOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_billingAddressId_fkey" FOREIGN KEY ("billingAddressId") REFERENCES "MailingAddress"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_shippingAddressId_fkey" FOREIGN KEY ("shippingAddressId") REFERENCES "MailingAddress"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_cartId_fkey" FOREIGN KEY ("cartId") REFERENCES "Cart"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_draftOrderId_fkey" FOREIGN KEY ("draftOrderId") REFERENCES "DraftOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LineItem" ADD CONSTRAINT "LineItem_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LineItem" ADD CONSTRAINT "LineItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LineItem" ADD CONSTRAINT "LineItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LineItem" ADD CONSTRAINT "LineItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxLine" ADD CONSTRAINT "TaxLine_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxLine" ADD CONSTRAINT "TaxLine_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxLine" ADD CONSTRAINT "TaxLine_lineItemId_fkey" FOREIGN KEY ("lineItemId") REFERENCES "LineItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxLine" ADD CONSTRAINT "TaxLine_shippingLineId_fkey" FOREIGN KEY ("shippingLineId") REFERENCES "ShippingLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShippingLine" ADD CONSTRAINT "ShippingLine_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShippingLine" ADD CONSTRAINT "ShippingLine_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShippingLine" ADD CONSTRAINT "ShippingLine_pickupLocationId_fkey" FOREIGN KEY ("pickupLocationId") REFERENCES "Location"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountApplication" ADD CONSTRAINT "DiscountApplication_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountApplication" ADD CONSTRAINT "DiscountApplication_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountApplication" ADD CONSTRAINT "DiscountApplication_discountId_fkey" FOREIGN KEY ("discountId") REFERENCES "Discount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountAllocation" ADD CONSTRAINT "DiscountAllocation_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountAllocation" ADD CONSTRAINT "DiscountAllocation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountAllocation" ADD CONSTRAINT "DiscountAllocation_discountApplicationId_fkey" FOREIGN KEY ("discountApplicationId") REFERENCES "DiscountApplication"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountAllocation" ADD CONSTRAINT "DiscountAllocation_lineItemId_fkey" FOREIGN KEY ("lineItemId") REFERENCES "LineItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountAllocation" ADD CONSTRAINT "DiscountAllocation_shippingLineId_fkey" FOREIGN KEY ("shippingLineId") REFERENCES "ShippingLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderTransaction" ADD CONSTRAINT "OrderTransaction_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderTransaction" ADD CONSTRAINT "OrderTransaction_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderTransaction" ADD CONSTRAINT "OrderTransaction_parentTransactionId_fkey" FOREIGN KEY ("parentTransactionId") REFERENCES "OrderTransaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderTransaction" ADD CONSTRAINT "OrderTransaction_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "Refund"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentOrder" ADD CONSTRAINT "FulfillmentOrder_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentOrder" ADD CONSTRAINT "FulfillmentOrder_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentOrder" ADD CONSTRAINT "FulfillmentOrder_assignedLocationId_fkey" FOREIGN KEY ("assignedLocationId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentOrder" ADD CONSTRAINT "FulfillmentOrder_destinationId_fkey" FOREIGN KEY ("destinationId") REFERENCES "MailingAddress"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentOrderLineItem" ADD CONSTRAINT "FulfillmentOrderLineItem_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentOrderLineItem" ADD CONSTRAINT "FulfillmentOrderLineItem_fulfillmentOrderId_fkey" FOREIGN KEY ("fulfillmentOrderId") REFERENCES "FulfillmentOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentOrderLineItem" ADD CONSTRAINT "FulfillmentOrderLineItem_lineItemId_fkey" FOREIGN KEY ("lineItemId") REFERENCES "LineItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentOrderLineItem" ADD CONSTRAINT "FulfillmentOrderLineItem_inventoryItemId_fkey" FOREIGN KEY ("inventoryItemId") REFERENCES "InventoryItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentHold" ADD CONSTRAINT "FulfillmentHold_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentHold" ADD CONSTRAINT "FulfillmentHold_fulfillmentOrderId_fkey" FOREIGN KEY ("fulfillmentOrderId") REFERENCES "FulfillmentOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Fulfillment" ADD CONSTRAINT "Fulfillment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Fulfillment" ADD CONSTRAINT "Fulfillment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Fulfillment" ADD CONSTRAINT "Fulfillment_fulfillmentOrderId_fkey" FOREIGN KEY ("fulfillmentOrderId") REFERENCES "FulfillmentOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Fulfillment" ADD CONSTRAINT "Fulfillment_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentLineItem" ADD CONSTRAINT "FulfillmentLineItem_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentLineItem" ADD CONSTRAINT "FulfillmentLineItem_fulfillmentId_fkey" FOREIGN KEY ("fulfillmentId") REFERENCES "Fulfillment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentLineItem" ADD CONSTRAINT "FulfillmentLineItem_lineItemId_fkey" FOREIGN KEY ("lineItemId") REFERENCES "LineItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentTrackingInfo" ADD CONSTRAINT "FulfillmentTrackingInfo_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentTrackingInfo" ADD CONSTRAINT "FulfillmentTrackingInfo_fulfillmentId_fkey" FOREIGN KEY ("fulfillmentId") REFERENCES "Fulfillment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentEvent" ADD CONSTRAINT "FulfillmentEvent_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentEvent" ADD CONSTRAINT "FulfillmentEvent_fulfillmentId_fkey" FOREIGN KEY ("fulfillmentId") REFERENCES "Fulfillment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundLineItem" ADD CONSTRAINT "RefundLineItem_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundLineItem" ADD CONSTRAINT "RefundLineItem_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "Refund"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundLineItem" ADD CONSTRAINT "RefundLineItem_lineItemId_fkey" FOREIGN KEY ("lineItemId") REFERENCES "LineItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundLineItem" ADD CONSTRAINT "RefundLineItem_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundShippingLine" ADD CONSTRAINT "RefundShippingLine_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundShippingLine" ADD CONSTRAINT "RefundShippingLine_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "Refund"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundShippingLine" ADD CONSTRAINT "RefundShippingLine_shippingLineId_fkey" FOREIGN KEY ("shippingLineId") REFERENCES "ShippingLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderAdjustment" ADD CONSTRAINT "OrderAdjustment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderAdjustment" ADD CONSTRAINT "OrderAdjustment_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "Refund"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DraftOrder" ADD CONSTRAINT "DraftOrder_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DraftOrder" ADD CONSTRAINT "DraftOrder_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DraftOrder" ADD CONSTRAINT "DraftOrder_billingAddressId_fkey" FOREIGN KEY ("billingAddressId") REFERENCES "MailingAddress"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DraftOrder" ADD CONSTRAINT "DraftOrder_shippingAddressId_fkey" FOREIGN KEY ("shippingAddressId") REFERENCES "MailingAddress"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DraftOrderLineItem" ADD CONSTRAINT "DraftOrderLineItem_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DraftOrderLineItem" ADD CONSTRAINT "DraftOrderLineItem_draftOrderId_fkey" FOREIGN KEY ("draftOrderId") REFERENCES "DraftOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DraftOrderLineItem" ADD CONSTRAINT "DraftOrderLineItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Discount" ADD CONSTRAINT "Discount_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountRedeemCode" ADD CONSTRAINT "DiscountRedeemCode_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountRedeemCode" ADD CONSTRAINT "DiscountRedeemCode_discountId_fkey" FOREIGN KEY ("discountId") REFERENCES "Discount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountItem" ADD CONSTRAINT "DiscountItem_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountItem" ADD CONSTRAINT "DiscountItem_discountId_fkey" FOREIGN KEY ("discountId") REFERENCES "Discount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountItem" ADD CONSTRAINT "DiscountItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountItem" ADD CONSTRAINT "DiscountItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountItem" ADD CONSTRAINT "DiscountItem_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "Collection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountCustomer" ADD CONSTRAINT "DiscountCustomer_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountCustomer" ADD CONSTRAINT "DiscountCustomer_discountId_fkey" FOREIGN KEY ("discountId") REFERENCES "Discount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountCustomer" ADD CONSTRAINT "DiscountCustomer_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountUsage" ADD CONSTRAINT "DiscountUsage_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountUsage" ADD CONSTRAINT "DiscountUsage_discountId_fkey" FOREIGN KEY ("discountId") REFERENCES "Discount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountUsage" ADD CONSTRAINT "DiscountUsage_redeemCodeId_fkey" FOREIGN KEY ("redeemCodeId") REFERENCES "DiscountRedeemCode"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountUsage" ADD CONSTRAINT "DiscountUsage_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountUsage" ADD CONSTRAINT "DiscountUsage_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryProfile" ADD CONSTRAINT "DeliveryProfile_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryLocationGroup" ADD CONSTRAINT "DeliveryLocationGroup_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryLocationGroup" ADD CONSTRAINT "DeliveryLocationGroup_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "DeliveryProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryLocationGroupLocation" ADD CONSTRAINT "DeliveryLocationGroupLocation_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryLocationGroupLocation" ADD CONSTRAINT "DeliveryLocationGroupLocation_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "DeliveryLocationGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryLocationGroupLocation" ADD CONSTRAINT "DeliveryLocationGroupLocation_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryZone" ADD CONSTRAINT "DeliveryZone_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryZone" ADD CONSTRAINT "DeliveryZone_locationGroupId_fkey" FOREIGN KEY ("locationGroupId") REFERENCES "DeliveryLocationGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryZoneCountry" ADD CONSTRAINT "DeliveryZoneCountry_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryZoneCountry" ADD CONSTRAINT "DeliveryZoneCountry_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "DeliveryZone"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryMethodDefinition" ADD CONSTRAINT "DeliveryMethodDefinition_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryMethodDefinition" ADD CONSTRAINT "DeliveryMethodDefinition_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "DeliveryZone"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryCondition" ADD CONSTRAINT "DeliveryCondition_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryCondition" ADD CONSTRAINT "DeliveryCondition_methodDefinitionId_fkey" FOREIGN KEY ("methodDefinitionId") REFERENCES "DeliveryMethodDefinition"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxRate" ADD CONSTRAINT "TaxRate_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxOverride" ADD CONSTRAINT "TaxOverride_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxOverride" ADD CONSTRAINT "TaxOverride_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "Collection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written constraints Prisma's schema language cannot express
CREATE UNIQUE INDEX "DeliveryProfile_one_default_per_store" ON "DeliveryProfile" ("storeId") WHERE "isDefault";
CREATE UNIQUE INDEX "PaymentProvider_one_stripe_per_store" ON "PaymentProvider" ("storeId") WHERE "kind" = 'STRIPE';
CREATE UNIQUE INDEX "Location_one_default_per_store" ON "Location" ("storeId") WHERE "isDefault";
ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_owner" CHECK ("cartId" IS NOT NULL OR "draftOrderId" IS NOT NULL);
ALTER TABLE "Order" ADD CONSTRAINT "Order_amounts_nonnegative" CHECK ("totalPrice" >= 0 AND "totalOutstanding" >= 0 AND "totalRefunded" >= 0);
