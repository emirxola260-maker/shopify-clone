import "server-only";
import { db } from "@/server/db";
import { enqueue } from "@/server/jobs";
import { kickJobs } from "@/server/jobs/kick";
import { formatAddressLines } from "@/server/modules/orders/core";
import { UserError } from "@/lib/action";

/**
 * Abandoned checkout detail (complements listAbandonedCheckouts in the orders module).
 * Store-scoped: a cart id from another store resolves to null.
 */
export async function getAbandonedCheckout(storeId: string, cartId: string) {
  const cart = await db.cart.findFirst({
    where: { id: cartId, storeId, checkoutStartedAt: { not: null } },
    include: {
      lines: {
        orderBy: { createdAt: "asc" },
        include: {
          variant: {
            select: {
              title: true,
              sku: true,
              price: true,
              media: { select: { alt: true, mediaFile: { select: { url: true } } } },
              product: { select: { id: true, title: true, featuredMedia: { select: { alt: true, mediaFile: { select: { url: true } } } } } },
            },
          },
        },
      },
      shippingAddress: true,
      billingAddress: true,
      customer: { select: { id: true, firstName: true, lastName: true, email: true, numberOfOrders: true } },
      discountCodes: { orderBy: { position: "asc" }, select: { code: true, applicable: true } },
      order: { select: { id: true, name: true } },
    },
  });
  if (!cart || !cart.checkoutStartedAt) return null;

  const lines = cart.lines.map((l) => {
    const media = l.variant.media ?? l.variant.product.featuredMedia;
    return {
      id: l.id,
      productId: l.variant.product.id,
      title: l.variant.product.title,
      variantTitle: l.variant.title === "Default Title" ? null : l.variant.title,
      sku: l.variant.sku,
      unitPrice: l.variant.price,
      quantity: l.quantity,
      total: l.variant.price * l.quantity,
      imageUrl: media?.mediaFile.url ?? null,
      imageAlt: media?.alt ?? null,
    };
  });
  const linesSubtotal = lines.reduce((s, l) => s + l.total, 0);
  // Checkout totals are snapshotted once the buyer reaches the payment step; before that, price the lines as they are now.
  const priced = cart.totalAmount > 0;
  const shippingAmount = priced ? cart.totalShippingAmount : cart.selectedDeliveryPrice;
  const subtotal = priced ? cart.subtotalAmount : linesSubtotal;
  const discount = priced ? cart.totalDiscountAmount : 0;
  const tax = priced ? cart.totalTaxAmount : 0;
  const customerName = cart.customer ? [cart.customer.firstName, cart.customer.lastName].filter(Boolean).join(" ") : "";
  const addressName = cart.shippingAddress ? [cart.shippingAddress.firstName, cart.shippingAddress.lastName].filter(Boolean).join(" ") : "";

  return {
    id: cart.id,
    email: cart.email,
    phone: cart.phone ?? cart.shippingAddress?.phone ?? null,
    name: customerName || addressName || null,
    customer: cart.customer ? { id: cart.customer.id, orders: cart.customer.numberOfOrders } : null,
    startedAt: cart.checkoutStartedAt,
    currency: cart.currencyCode,
    active: cart.status === "ACTIVE" && !cart.order,
    order: cart.order,
    recoveryToken: cart.recoveryToken,
    recoveryEmailState: cart.recoveryEmailState,
    recoveryEmailSentAt: cart.recoveryEmailSentAt,
    recoveredAt: cart.recoveredAt,
    acceptsMarketing: cart.acceptsMarketing,
    lines,
    itemCount: lines.reduce((s, l) => s + l.quantity, 0),
    subtotal,
    discount,
    discountCodes: cart.discountCodes.map((d) => d.code),
    shipping: shippingAmount,
    shippingTitle: cart.selectedDeliveryTitle,
    tax,
    total: priced ? cart.totalAmount : subtotal + (shippingAmount ?? 0),
    shippingAddress: cart.shippingAddress ? formatAddressLines(cart.shippingAddress) : null,
    billingAddress: cart.billingAddress ? formatAddressLines(cart.billingAddress) : null,
    billingSameAsShipping: cart.billingSameAsShipping || (cart.billingAddressId != null && cart.billingAddressId === cart.shippingAddressId),
  };
}

export type AbandonedCheckoutDetail = NonNullable<Awaited<ReturnType<typeof getAbandonedCheckout>>>;

/**
 * Queue the cart recovery email now (ABANDONED_CHECKOUT email job) and mark the checkout as sent.
 * The job runner renders and delivers it; kickJobs() runs it right after the response.
 */
export async function sendRecoveryEmail(storeId: string, cartId: string): Promise<{ sentAt: Date }> {
  const cart = await db.cart.findFirst({
    where: { id: cartId, storeId, checkoutStartedAt: { not: null } },
    select: { id: true, email: true, status: true, recoveryToken: true, order: { select: { id: true } } },
  });
  if (!cart) throw new UserError("Checkout not found");
  if (cart.order || cart.status !== "ACTIVE") throw new UserError("This checkout was already completed or has expired");
  if (!cart.email) throw new UserError("This checkout has no email address to send to");
  if (!cart.recoveryToken) throw new UserError("This checkout has no recovery link");

  const sentAt = new Date();
  await db.$transaction(async (tx) => {
    await enqueue(tx, "SEND_EMAIL", { kind: "ABANDONED_CHECKOUT", cartId: cart.id }, { storeId, uniqueKey: `abandoned-checkout-manual:${cart.id}` });
    await tx.cart.update({ where: { id: cart.id }, data: { recoveryEmailState: "SENT", recoveryEmailSentAt: sentAt } });
  });
  kickJobs();
  return { sentAt };
}
