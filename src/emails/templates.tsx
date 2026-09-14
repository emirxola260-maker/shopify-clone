import { Text } from "react-email";
import { AddressBlock, Cta, DeliveryBlock, EmailLayout, LineItems, Paragraph, Title, Totals, money, type EmailOrder } from "./components";

export function OrderConfirmationEmail({ order }: { order: EmailOrder }) {
  const pending = Boolean(order.paymentInstructions);
  return (
    <EmailLayout preview={`Order ${order.orderName} confirmed`} storeName={order.storeName} storeUrl={order.storeUrl}>
      <Title>Thank you for your purchase{order.customerFirstName ? `, ${order.customerFirstName}` : ""}!</Title>
      <Paragraph>
        {pending
          ? `We've received order ${order.orderName}. It will be processed once your payment arrives.`
          : order.pickupLocation
            ? `We're getting order ${order.orderName} ready. We'll let you know as soon as it's ready for pickup.`
            : `We're getting order ${order.orderName} ready to ship. We'll let you know as soon as it's on its way.`}
      </Paragraph>
      {pending && (
        <Text style={{ backgroundColor: "#fff8e1", borderRadius: 6, fontSize: 14, padding: 12, whiteSpace: "pre-line" }}>
          <strong>{order.paymentMethod}</strong>
          {"\n"}
          {order.paymentInstructions}
        </Text>
      )}
      <Cta href={order.statusUrl}>View your order</Cta>
      <LineItems lines={order.lines} currency={order.currency} />
      <Totals order={order} />
      <DeliveryBlock order={order} />
      {order.paymentMethod && !pending && <AddressBlock title="Payment" lines={[order.paymentMethod]} />}
    </EmailLayout>
  );
}

export function ShippingConfirmationEmail({ order, tracking, items }: { order: EmailOrder; tracking: { company: string | null; number: string | null; url: string | null } | null; items: EmailOrder["lines"] }) {
  return (
    <EmailLayout preview={`Order ${order.orderName} is on its way`} storeName={order.storeName} storeUrl={order.storeUrl}>
      <Title>Your order is on the way</Title>
      <Paragraph>Items from order {order.orderName} have shipped.</Paragraph>
      {tracking?.number && (
        <Paragraph>
          {tracking.company ? `${tracking.company} tracking number: ` : "Tracking number: "}
          {tracking.number}
        </Paragraph>
      )}
      <Cta href={tracking?.url || order.statusUrl}>{tracking?.url ? "Track your shipment" : "View your order"}</Cta>
      <LineItems lines={items} currency={order.currency} />
      <AddressBlock title="Shipping address" lines={order.shippingAddress} />
    </EmailLayout>
  );
}

export function ReadyForPickupEmail({ order, location }: { order: EmailOrder; location: { name: string; address: string[]; instructions: string | null } }) {
  return (
    <EmailLayout preview={`Order ${order.orderName} is ready for pickup`} storeName={order.storeName} storeUrl={order.storeUrl}>
      <Title>Your order is ready for pickup</Title>
      <Paragraph>Bring your order number ({order.orderName}) when you come to collect it.</Paragraph>
      <AddressBlock title={location.name} lines={location.address} />
      {location.instructions && <Paragraph>{location.instructions}</Paragraph>}
      <Cta href={order.statusUrl}>View your order</Cta>
    </EmailLayout>
  );
}

export function RefundEmail({ order, amount, items }: { order: EmailOrder; amount: number; items: EmailOrder["lines"] }) {
  return (
    <EmailLayout preview={`Refund for order ${order.orderName}`} storeName={order.storeName} storeUrl={order.storeUrl}>
      <Title>You&apos;ve been refunded {money(amount, order.currency)}</Title>
      <Paragraph>
        We&apos;ve issued a refund for order {order.orderName}. Depending on your bank, it can take up to 10 business days to appear on your statement.
      </Paragraph>
      {items.length > 0 && <LineItems lines={items} currency={order.currency} />}
      <Cta href={order.statusUrl}>View your order</Cta>
    </EmailLayout>
  );
}

export function OrderCancelledEmail({ order, reason, refunded }: { order: EmailOrder; reason: string | null; refunded: number }) {
  return (
    <EmailLayout preview={`Order ${order.orderName} has been cancelled`} storeName={order.storeName} storeUrl={order.storeUrl}>
      <Title>Your order has been cancelled</Title>
      <Paragraph>
        Order {order.orderName} was cancelled{reason ? ` (${reason.toLowerCase()})` : ""}.
        {refunded > 0 ? ` A refund of ${money(refunded, order.currency)} is on its way.` : ""}
      </Paragraph>
      <LineItems lines={order.lines} currency={order.currency} />
    </EmailLayout>
  );
}

export function AbandonedCheckoutEmail({ storeName, storeUrl, recoverUrl, lines, currency }: { storeName: string; storeUrl: string; recoverUrl: string; lines: EmailOrder["lines"]; currency: string }) {
  return (
    <EmailLayout preview="You left something in your cart" storeName={storeName} storeUrl={storeUrl}>
      <Title>You left something behind</Title>
      <Paragraph>Your cart is saved. Complete your purchase whenever you&apos;re ready.</Paragraph>
      <Cta href={recoverUrl}>Return to your cart</Cta>
      <LineItems lines={lines} currency={currency} />
    </EmailLayout>
  );
}

export function DraftOrderInvoiceEmail({ order, payUrl, message }: { order: EmailOrder; payUrl: string; message: string | null }) {
  return (
    <EmailLayout preview={`Invoice ${order.orderName} from ${order.storeName}`} storeName={order.storeName} storeUrl={order.storeUrl}>
      <Title>Complete your purchase</Title>
      {message ? <Paragraph>{message}</Paragraph> : <Paragraph>{order.storeName} created an order for you. Review it and pay securely below.</Paragraph>}
      <Cta href={payUrl}>Complete your purchase</Cta>
      <LineItems lines={order.lines} currency={order.currency} />
      <Totals order={order} />
    </EmailLayout>
  );
}

export function StaffNewOrderEmail({ order, adminUrl }: { order: EmailOrder; adminUrl: string }) {
  return (
    <EmailLayout preview={`New order ${order.orderName}: ${money(order.total, order.currency)}`} storeName={order.storeName} storeUrl={order.storeUrl}>
      <Title>New order {order.orderName}</Title>
      <Paragraph>
        {order.customerFirstName ?? "A customer"} placed an order for {money(order.total, order.currency)}.
      </Paragraph>
      <Cta href={adminUrl}>View order in admin</Cta>
      <LineItems lines={order.lines} currency={order.currency} />
      <Totals order={order} />
      <DeliveryBlock order={order} />
    </EmailLayout>
  );
}

/** A new gift card: the full code, its value and (for gifts) the sender's message. */
export function GiftCardCreatedEmail({
  storeName,
  storeUrl,
  code,
  value,
  currency,
  expiresOn,
  recipientName,
  senderMessage,
}: {
  storeName: string;
  storeUrl: string;
  code: string;
  value: number;
  currency: string;
  expiresOn: string | null;
  recipientName: string | null;
  senderMessage: string | null;
}) {
  return (
    <EmailLayout preview={`Your ${money(value, currency)} gift card for ${storeName}`} storeName={storeName} storeUrl={storeUrl}>
      <Title>{recipientName ? `${recipientName}, here's your gift card` : "Here's your gift card"}</Title>
      <Paragraph>
        Use this {money(value, currency)} gift card at {storeName} by entering the code at checkout.
      </Paragraph>
      {senderMessage ? <Paragraph>&ldquo;{senderMessage}&rdquo;</Paragraph> : null}
      <Text style={{ fontSize: "24px", fontWeight: 700, letterSpacing: "3px", margin: "16px 0", fontFamily: "monospace" }}>{code}</Text>
      {expiresOn ? <Paragraph>This gift card expires on {expiresOn}.</Paragraph> : <Paragraph>This gift card doesn&apos;t expire.</Paragraph>}
      <Cta href={storeUrl}>Visit the store</Cta>
    </EmailLayout>
  );
}

/** One-time login code for a storefront customer account. */
export function CustomerLoginCodeEmail({ storeName, storeUrl, code, minutes }: { storeName: string; storeUrl: string; code: string; minutes: number }) {
  return (
    <EmailLayout preview={`${code} is your login code for ${storeName}`} storeName={storeName} storeUrl={storeUrl}>
      <Title>Your login code</Title>
      <Paragraph>Enter this code to log in to your {storeName} account. It expires in {minutes} minutes.</Paragraph>
      <Text style={{ fontSize: "28px", fontWeight: 700, letterSpacing: "6px", margin: "16px 0" }}>{code}</Text>
      <Paragraph>If you didn&apos;t try to log in, you can ignore this email.</Paragraph>
    </EmailLayout>
  );
}
