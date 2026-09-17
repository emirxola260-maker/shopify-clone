import { Link, Section, Text } from "react-email";
import { AddressBlock, Cta, DeliveryBlock, EmailLayout, Intro, LineItems, Paragraph, ProductBlock, ProductGrid, Title, Totals, money, type EmailOrder, type EmailProductCard } from "./components";

/** Every template takes the store's optional intro message (Settings › Notifications), shown above its own content. */
type WithIntro = { intro?: string | null };

export function OrderConfirmationEmail({ order, intro }: { order: EmailOrder } & WithIntro) {
  const pending = Boolean(order.paymentInstructions);
  return (
    <EmailLayout preview={`Order ${order.orderName} confirmed`} storeName={order.storeName} storeUrl={order.storeUrl}>
      <Intro text={intro} />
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

export function ShippingConfirmationEmail({ order, tracking, items, intro }: { order: EmailOrder; tracking: { company: string | null; number: string | null; url: string | null } | null; items: EmailOrder["lines"] } & WithIntro) {
  return (
    <EmailLayout preview={`Order ${order.orderName} is on its way`} storeName={order.storeName} storeUrl={order.storeUrl}>
      <Intro text={intro} />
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

export function ReadyForPickupEmail({ order, location, intro }: { order: EmailOrder; location: { name: string; address: string[]; instructions: string | null } } & WithIntro) {
  return (
    <EmailLayout preview={`Order ${order.orderName} is ready for pickup`} storeName={order.storeName} storeUrl={order.storeUrl}>
      <Intro text={intro} />
      <Title>Your order is ready for pickup</Title>
      <Paragraph>Bring your order number ({order.orderName}) when you come to collect it.</Paragraph>
      <AddressBlock title={location.name} lines={location.address} />
      {location.instructions && <Paragraph>{location.instructions}</Paragraph>}
      <Cta href={order.statusUrl}>View your order</Cta>
    </EmailLayout>
  );
}

export function RefundEmail({ order, amount, items, intro }: { order: EmailOrder; amount: number; items: EmailOrder["lines"] } & WithIntro) {
  return (
    <EmailLayout preview={`Refund for order ${order.orderName}`} storeName={order.storeName} storeUrl={order.storeUrl}>
      <Intro text={intro} />
      <Title>You&apos;ve been refunded {money(amount, order.currency)}</Title>
      <Paragraph>
        We&apos;ve issued a refund for order {order.orderName}. Depending on your bank, it can take up to 10 business days to appear on your statement.
      </Paragraph>
      {items.length > 0 && <LineItems lines={items} currency={order.currency} />}
      <Cta href={order.statusUrl}>View your order</Cta>
    </EmailLayout>
  );
}

/**
 * What an edit changed, and the two figures that follow from it. They are never netted: on a paid
 * order the customer both gets money back for what was removed and owes money for what was added.
 */
export function OrderEditedEmail({
  order,
  added,
  removed,
  amountDue,
  amountRefunded,
  intro,
}: { order: EmailOrder; added: EmailOrder["lines"]; removed: EmailOrder["lines"]; amountDue: number; amountRefunded: number } & WithIntro) {
  return (
    <EmailLayout preview={`Order ${order.orderName} was updated`} storeName={order.storeName} storeUrl={order.storeUrl}>
      <Intro text={intro} />
      <Title>Your order has changed</Title>
      <Paragraph>
        We&apos;ve updated order {order.orderName}. Here&apos;s what changed, and what it means for the total of {money(order.total, order.currency)}.
      </Paragraph>
      {added.length > 0 && (
        <>
          <Paragraph>Added to your order</Paragraph>
          <LineItems lines={added} currency={order.currency} />
        </>
      )}
      {removed.length > 0 && (
        <>
          <Paragraph>Removed from your order</Paragraph>
          <LineItems lines={removed} currency={order.currency} />
        </>
      )}
      {amountRefunded > 0 && <Paragraph>{money(amountRefunded, order.currency)} has been refunded to your original payment method. Depending on your bank, it can take up to 10 business days to appear.</Paragraph>}
      {amountDue > 0 && <Paragraph>{money(amountDue, order.currency)} is still to pay for the items that were added. We&apos;ll be in touch about settling it.</Paragraph>}
      <Cta href={order.statusUrl}>View your order</Cta>
    </EmailLayout>
  );
}

export function OrderCancelledEmail({ order, reason, refunded, intro }: { order: EmailOrder; reason: string | null; refunded: number } & WithIntro) {
  return (
    <EmailLayout preview={`Order ${order.orderName} has been cancelled`} storeName={order.storeName} storeUrl={order.storeUrl}>
      <Intro text={intro} />
      <Title>Your order has been cancelled</Title>
      <Paragraph>
        Order {order.orderName} was cancelled{reason ? ` (${reason.toLowerCase()})` : ""}.
        {refunded > 0 ? ` A refund of ${money(refunded, order.currency)} is on its way.` : ""}
      </Paragraph>
      <LineItems lines={order.lines} currency={order.currency} />
    </EmailLayout>
  );
}

export function AbandonedCheckoutEmail({ storeName, storeUrl, recoverUrl, lines, currency, intro }: { storeName: string; storeUrl: string; recoverUrl: string; lines: EmailOrder["lines"]; currency: string } & WithIntro) {
  return (
    <EmailLayout preview="You left something in your cart" storeName={storeName} storeUrl={storeUrl}>
      <Intro text={intro} />
      <Title>You left something behind</Title>
      <Paragraph>Your cart is saved. Complete your purchase whenever you&apos;re ready.</Paragraph>
      <Cta href={recoverUrl}>Return to your cart</Cta>
      <LineItems lines={lines} currency={currency} />
    </EmailLayout>
  );
}

export function DraftOrderInvoiceEmail({ order, payUrl, message, intro }: { order: EmailOrder; payUrl: string; message: string | null } & WithIntro) {
  return (
    <EmailLayout preview={`Invoice ${order.orderName} from ${order.storeName}`} storeName={order.storeName} storeUrl={order.storeUrl}>
      <Intro text={intro} />
      <Title>Complete your purchase</Title>
      {message ? <Paragraph>{message}</Paragraph> : <Paragraph>{order.storeName} created an order for you. Review it and pay securely below.</Paragraph>}
      <Cta href={payUrl}>Complete your purchase</Cta>
      <LineItems lines={order.lines} currency={order.currency} />
      <Totals order={order} />
    </EmailLayout>
  );
}

export function StaffNewOrderEmail({ order, adminUrl, intro }: { order: EmailOrder; adminUrl: string } & WithIntro) {
  return (
    <EmailLayout preview={`New order ${order.orderName}: ${money(order.total, order.currency)}`} storeName={order.storeName} storeUrl={order.storeUrl}>
      <Intro text={intro} />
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
  intro,
}: WithIntro & {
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
      <Intro text={intro} />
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
export function CustomerLoginCodeEmail({ storeName, storeUrl, code, minutes, intro }: { storeName: string; storeUrl: string; code: string; minutes: number } & WithIntro) {
  return (
    <EmailLayout preview={`${code} is your login code for ${storeName}`} storeName={storeName} storeUrl={storeUrl}>
      <Intro text={intro} />
      <Title>Your login code</Title>
      <Paragraph>Enter this code to log in to your {storeName} account. It expires in {minutes} minutes.</Paragraph>
      <Text style={{ fontSize: "28px", fontWeight: 700, letterSpacing: "6px", margin: "16px 0" }}>{code}</Text>
      <Paragraph>If you didn&apos;t try to log in, you can ignore this email.</Paragraph>
    </EmailLayout>
  );
}

/**
 * A shopper wrote a review and it is waiting for a decision. Staff-facing, like StaffNewOrderEmail:
 * it says what was written and links to the moderation queue, because nothing in it is public yet.
 */
export function StaffNewReviewEmail({
  storeName,
  storeUrl,
  productTitle,
  rating,
  title,
  body,
  authorName,
  verifiedPurchase,
  adminUrl,
  intro,
}: WithIntro & {
  storeName: string;
  storeUrl: string;
  productTitle: string;
  rating: number;
  title: string | null;
  body: string;
  authorName: string;
  verifiedPurchase: boolean;
  adminUrl: string;
}) {
  const stars = `${"★".repeat(Math.max(0, Math.min(5, rating)))}${"☆".repeat(Math.max(0, 5 - rating))}`;
  return (
    <EmailLayout preview={`New ${rating}-star review of ${productTitle}`} storeName={storeName} storeUrl={storeUrl}>
      <Intro text={intro} />
      <Title>New review of {productTitle}</Title>
      <Paragraph>
        {authorName} left {rating} out of 5 stars {stars}
        {verifiedPurchase ? " — a verified purchase." : "."}
      </Paragraph>
      {title && <Paragraph>{title}</Paragraph>}
      <Text style={{ backgroundColor: "#f6f6f7", borderRadius: 6, fontSize: 14, padding: 12, whiteSpace: "pre-line" }}>{body}</Text>
      <Paragraph>It stays hidden from your storefront until you publish it.</Paragraph>
      <Cta href={adminUrl}>Moderate reviews</Cta>
    </EmailLayout>
  );
}

/** What a campaign features under its body: nothing, one product, or one collection. */
export type CampaignBlockView =
  | { kind: "PRODUCT"; product: EmailProductCard }
  | { kind: "COLLECTION"; title: string; url: string; products: EmailProductCard[] };

/**
 * A marketing campaign, the one email of this store nobody asked for individually.
 *
 * Two things set it apart from every template above. Its body is the merchant's own HTML, written
 * in the same editor as Pages and sanitized by the same `sanitizeRichText` before it was stored, so
 * it is injected rather than composed — the security model is the storefront's, unchanged. And its
 * footer replaces the "reply to this email" line with an unsubscribe link and the store's postal
 * address, because a bulk send has to carry a way out; the same URL travels in a List-Unsubscribe
 * header so a mail client can offer it in its own chrome.
 */
export function CampaignEmail({
  storeName,
  storeUrl,
  preheader,
  bodyHtml,
  block,
  unsubscribeUrl,
  postalAddress,
  intro,
}: WithIntro & {
  storeName: string;
  storeUrl: string;
  preheader: string;
  bodyHtml: string;
  block: CampaignBlockView | null;
  unsubscribeUrl: string;
  postalAddress: string[] | null;
}) {
  return (
    <EmailLayout
      preview={preheader}
      storeName={storeName}
      storeUrl={storeUrl}
      footer={
        <>
          <Text style={{ color: "#6b6b6b", fontSize: 12, lineHeight: "18px", margin: "0 0 8px" }}>
            You are receiving this because you subscribed to email from {storeName}.{" "}
            <Link href={unsubscribeUrl} data-campaign-unsubscribe="">
              Unsubscribe
            </Link>
            .
          </Text>
          {postalAddress?.length ? <Text style={{ color: "#6b6b6b", fontSize: 12, lineHeight: "18px", margin: 0 }}>{postalAddress.join(", ")}</Text> : null}
        </>
      }
    >
      <Intro text={intro} />
      {/* the merchant's own markup, sanitized when it was saved — the same HTML their pages render */}
      <Section style={{ margin: "20px 0 4px" }}>
        <div style={{ color: "#303030", fontSize: 15, lineHeight: "23px" }} dangerouslySetInnerHTML={{ __html: bodyHtml }} />
      </Section>
      {block?.kind === "PRODUCT" && <ProductBlock product={block.product} />}
      {block?.kind === "COLLECTION" && <ProductGrid heading={block.title} url={block.url} products={block.products} />}
    </EmailLayout>
  );
}
