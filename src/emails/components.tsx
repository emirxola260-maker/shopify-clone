import { Fragment } from "react";
import { Body, Button, Column, Container, Head, Heading, Hr, Html, Img, Link, Preview, Row, Section, Text } from "react-email";

/**
 * Data shared by every customer-facing order email. Money is minor units, split the way checkout
 * shows it: subtotal − discount + shipping (+ tax unless included) = total.
 */
export type EmailOrder = {
  storeName: string;
  storeUrl: string;
  currency: string;
  orderName: string;
  statusUrl: string;
  customerFirstName: string | null;
  /** `total` is after item discounts; `originalTotal` (when given) is shown struck through when it differs */
  lines: { title: string; variantTitle: string | null; quantity: number; total: number; originalTotal?: number; imageUrl: string | null }[];
  /** before any discount */
  subtotal: number;
  /** item and order discounts; a shipping discount is already taken off `shipping` */
  discount: number;
  /** delivery charged, after its discount */
  shipping: number;
  shippingTitle: string | null;
  /** set for pickup orders, which have no shipping address */
  pickupLocation: { name: string; address: string[] } | null;
  tax: number;
  taxesIncluded: boolean;
  total: number;
  shippingAddress: string[] | null;
  paymentMethod: string | null;
  paymentInstructions: string | null;
};

export const money = (amount: number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount / (["JPY", "KRW", "VND"].includes(currency) ? 1 : 100));

const styles = {
  body: { backgroundColor: "#f4f4f4", fontFamily: "Helvetica, Arial, sans-serif", margin: 0, padding: "24px 0" },
  container: { backgroundColor: "#ffffff", borderRadius: 8, margin: "0 auto", maxWidth: 560, padding: "32px 32px 24px" },
  store: { fontSize: 18, fontWeight: 700, margin: 0 },
  h1: { fontSize: 22, margin: "24px 0 8px" },
  muted: { color: "#6b6b6b", fontSize: 14, lineHeight: "22px", margin: "0 0 12px" },
  intro: { color: "#303030", fontSize: 15, lineHeight: "23px", margin: "0 0 12px" },
  button: { backgroundColor: "#111111", borderRadius: 6, color: "#ffffff", fontSize: 15, padding: "12px 20px", textDecoration: "none" },
  label: { color: "#6b6b6b", fontSize: 14, margin: "4px 0" },
  value: { fontSize: 14, margin: "4px 0", textAlign: "right" as const },
  total: { fontSize: 16, fontWeight: 700, margin: "8px 0" },
};

/**
 * The frame every email of this store renders in.
 *
 * `footer` replaces what sits under the rule. Transactional mail leaves it out and keeps the
 * reply-to line: it answers a message the recipient caused. Bulk mail has to put something else
 * there — an unsubscribe link and a postal address — and it replaces the line rather than adding
 * to it, because "reply to this email" is wrong for a send nobody asked for.
 */
export function EmailLayout({
  preview,
  storeName,
  storeUrl,
  footer,
  children,
}: {
  preview: string;
  storeName: string;
  storeUrl: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Html lang="en">
      <Head />
      <Preview>{preview}</Preview>
      <Body style={styles.body}>
        <Container style={styles.container}>
          <Link href={storeUrl} style={{ color: "#111111", textDecoration: "none" }}>
            <Text style={styles.store}>{storeName}</Text>
          </Link>
          {children}
          <Hr style={{ borderColor: "#e6e6e6", margin: "28px 0 16px" }} />
          {footer ?? (
            <Text style={{ ...styles.muted, fontSize: 12 }}>
              If you have any questions, reply to this email or contact us at <Link href={storeUrl}>{storeUrl.replace(/^https?:\/\//, "")}</Link>.
            </Text>
          )}
        </Container>
      </Body>
    </Html>
  );
}

export function Title({ children }: { children: React.ReactNode }) {
  return (
    <Heading as="h1" style={styles.h1}>
      {children}
    </Heading>
  );
}

export function Paragraph({ children }: { children: React.ReactNode }) {
  return <Text style={styles.muted}>{children}</Text>;
}

/**
 * The store's own intro message (Settings › Notifications), above the built-in content. Plain
 * text only: it is passed to React as text, so any markup in it is escaped. A blank line starts a
 * new paragraph and a single line break becomes <br>, which every email client understands
 * (unlike `white-space: pre-line`).
 */
export function Intro({ text }: { text?: string | null }) {
  const paragraphs = (text ?? "")
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (!paragraphs.length) return null;
  return (
    <Section style={{ margin: "20px 0 4px" }} data-intro="">
      {paragraphs.map((p, i) => (
        <Text key={i} style={styles.intro}>
          {p.split("\n").map((line, j) => (
            <Fragment key={j}>
              {j > 0 && <br />}
              {line}
            </Fragment>
          ))}
        </Text>
      ))}
    </Section>
  );
}

export function Cta({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Section style={{ margin: "20px 0" }}>
      <Button href={href} style={styles.button}>
        {children}
      </Button>
    </Section>
  );
}

export function LineItems({ lines, currency }: { lines: EmailOrder["lines"]; currency: string }) {
  return (
    <Section style={{ margin: "16px 0" }}>
      {lines.map((l, i) => (
        <Row key={i} style={{ marginBottom: 12 }}>
          <Column style={{ width: 64, verticalAlign: "top" }}>
            {l.imageUrl ? <Img src={l.imageUrl} width={56} height={56} alt="" style={{ borderRadius: 6, objectFit: "cover" }} /> : null}
          </Column>
          <Column style={{ verticalAlign: "top" }}>
            <Text style={{ fontSize: 14, margin: 0 }}>
              {l.title} × {l.quantity}
            </Text>
            {l.variantTitle ? <Text style={{ color: "#6b6b6b", fontSize: 13, margin: 0 }}>{l.variantTitle}</Text> : null}
          </Column>
          <Column style={{ textAlign: "right", verticalAlign: "top", width: 100 }}>
            {l.originalTotal !== undefined && l.originalTotal !== l.total ? (
              <Text style={{ color: "#6b6b6b", fontSize: 12, margin: 0, textDecoration: "line-through" }}>{money(l.originalTotal, currency)}</Text>
            ) : null}
            <Text style={{ fontSize: 14, margin: 0 }}>{money(l.total, currency)}</Text>
          </Column>
        </Row>
      ))}
    </Section>
  );
}

function SummaryRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <Row>
      <Column>
        <Text style={strong ? styles.total : styles.label}>{label}</Text>
      </Column>
      <Column>
        <Text style={strong ? { ...styles.total, textAlign: "right" } : styles.value}>{value}</Text>
      </Column>
    </Row>
  );
}

export function Totals({ order }: { order: EmailOrder }) {
  const m = (n: number) => money(n, order.currency);
  return (
    <Section>
      <Hr style={{ borderColor: "#e6e6e6" }} />
      <SummaryRow label="Subtotal" value={m(order.subtotal)} />
      {order.discount > 0 && <SummaryRow label="Discounts" value={`-${m(order.discount)}`} />}
      <SummaryRow label={order.pickupLocation ? "Pickup" : order.shippingTitle ? `Shipping (${order.shippingTitle})` : "Shipping"} value={order.shipping === 0 ? "Free" : m(order.shipping)} />
      {!order.taxesIncluded && order.tax > 0 && <SummaryRow label="Taxes" value={m(order.tax)} />}
      <SummaryRow label="Total" value={`${m(order.total)} ${order.currency}`} strong />
      {order.taxesIncluded && order.tax > 0 && <Text style={{ ...styles.muted, textAlign: "right" }}>Including {m(order.tax)} in taxes</Text>}
    </Section>
  );
}

/** Where the order goes: the pickup location for pickup orders, otherwise the shipping address. */
export function DeliveryBlock({ order }: { order: EmailOrder }) {
  if (order.pickupLocation) return <AddressBlock title="Pickup location" lines={[order.pickupLocation.name, ...order.pickupLocation.address]} />;
  return <AddressBlock title="Shipping address" lines={order.shippingAddress} />;
}

export function AddressBlock({ title, lines }: { title: string; lines: string[] | null }) {
  if (!lines?.length) return null;
  return (
    <Section style={{ marginTop: 16 }}>
      <Text style={{ fontSize: 14, fontWeight: 700, margin: "0 0 4px" }}>{title}</Text>
      {lines.map((l, i) => (
        <Text key={i} style={{ fontSize: 14, margin: 0 }}>
          {l}
        </Text>
      ))}
    </Section>
  );
}

/**
 * One product or one collection, featured under a campaign's body.
 *
 * Money arrives already formatted: the block is built by a job that knows the store's currency, and
 * an email template is the wrong place to decide how a price is written.
 */
export type EmailProductCard = { title: string; url: string; imageUrl: string | null; price: string; compareAtPrice: string | null };

export function ProductBlock({ product, cta = "View product" }: { product: EmailProductCard; cta?: string }) {
  return (
    <Section style={{ border: "1px solid #e6e6e6", borderRadius: 8, margin: "20px 0", padding: 16 }} data-campaign-block="product">
      <Row>
        {product.imageUrl ? (
          <Column style={{ width: 96, verticalAlign: "top" }}>
            <Link href={product.url}>
              <Img src={product.imageUrl} width={80} height={80} alt="" style={{ borderRadius: 6, objectFit: "cover" }} />
            </Link>
          </Column>
        ) : null}
        <Column style={{ verticalAlign: "top" }}>
          <Text style={{ fontSize: 16, fontWeight: 700, margin: "0 0 4px" }}>
            <Link href={product.url} style={{ color: "#111111", textDecoration: "none" }}>
              {product.title}
            </Link>
          </Text>
          <Text style={{ fontSize: 14, margin: 0 }}>
            {product.compareAtPrice ? <span style={{ color: "#6b6b6b", marginRight: 6, textDecoration: "line-through" }}>{product.compareAtPrice}</span> : null}
            {product.price}
          </Text>
          <Text style={{ margin: "12px 0 0" }}>
            <Link href={product.url} style={{ ...styles.button, display: "inline-block" }}>
              {cta}
            </Link>
          </Text>
        </Column>
      </Row>
    </Section>
  );
}

/** A collection: its name, a few of the products in it, and one link to the rest. */
export function ProductGrid({ heading, url, products, cta = "Shop the collection" }: { heading: string; url: string; products: EmailProductCard[]; cta?: string }) {
  return (
    <Section style={{ border: "1px solid #e6e6e6", borderRadius: 8, margin: "20px 0", padding: 16 }} data-campaign-block="collection">
      <Text style={{ fontSize: 16, fontWeight: 700, margin: "0 0 12px" }}>
        <Link href={url} style={{ color: "#111111", textDecoration: "none" }}>
          {heading}
        </Link>
      </Text>
      {products.map((p) => (
        <Row key={p.url} style={{ marginBottom: 10 }}>
          {p.imageUrl ? (
            <Column style={{ width: 64, verticalAlign: "top" }}>
              <Img src={p.imageUrl} width={56} height={56} alt="" style={{ borderRadius: 6, objectFit: "cover" }} />
            </Column>
          ) : null}
          <Column style={{ verticalAlign: "top" }}>
            <Text style={{ fontSize: 14, margin: 0 }}>
              <Link href={p.url} style={{ color: "#111111", textDecoration: "none" }}>
                {p.title}
              </Link>
            </Text>
            <Text style={{ color: "#6b6b6b", fontSize: 13, margin: 0 }}>{p.price}</Text>
          </Column>
        </Row>
      ))}
      <Text style={{ margin: "12px 0 0" }}>
        <Link href={url} style={{ ...styles.button, display: "inline-block" }}>
          {cta}
        </Link>
      </Text>
    </Section>
  );
}
