import "server-only";
import { render } from "react-email";
import { db } from "@/server/db";
import { sendEmail } from "@/server/email";
import { storefrontUrl } from "@/lib/hosts";
import { UserError } from "@/lib/action";
import { sanitizeRichText } from "@/server/sanitize";
import { money } from "@/emails/components";
import { CampaignEmail, type CampaignBlockView } from "@/emails/templates";
import { cardInclude, toCard, visible } from "@/server/storefront/queries";
import { TEST_SENDS_PER_MINUTE, TEST_SUBJECT_PREFIX } from "@/server/modules/notifications/catalog";
import { cleanSubject, interpolate, type PlaceholderValues } from "@/server/modules/notifications/placeholders";
import { interpolateHtml } from "@/lib/marketing/campaign";
import { signUnsubscribeToken } from "./unsubscribe";

/**
 * Turning a stored campaign into the email one customer receives.
 *
 * The one asymmetry worth knowing: the **subject** is interpolated as plain text (React escapes it
 * once on its way into the message, so escaping here would show a reader `&amp;`), while the
 * **body** is interpolated as HTML, with every value escaped first — the body is markup and is
 * injected with dangerouslySetInnerHTML, so an unescaped `<` in a customer's name would close the
 * paragraph it landed in. `interpolateHtml` in src/lib/marketing/campaign.ts is that pair.
 *
 * Nothing here is cached. Every read in src/server/storefront/queries.ts is "use cache" + cacheLife,
 * which throws outside a Next request, and a campaign batch runs in a job — so the featured product
 * is read with a plain query built from that file's exported `visible` filter and `toCard`, which
 * keeps one definition of "a published product" rather than two.
 */

export type CampaignStore = {
  id: string;
  name: string;
  email: string;
  contactEmail: string | null;
  currencyCode: string;
  /** the store's zone, because a segment query compiles dates in it */
  ianaTimezone: string;
  handle: string;
  url: string;
  postalAddress: string[] | null;
};

export type CampaignContent = {
  id: string;
  title: string;
  subject: string;
  preheader: string | null;
  bodyHtml: string;
  block: "NONE" | "PRODUCT" | "COLLECTION";
  productId: string | null;
  collectionId: string | null;
};

export type CampaignRecipient = { customerId: string; email: string; firstName?: string | null };

/** The store as the mailer needs it, with its postal address when the merchant has filled one in. */
export async function campaignStore(storeId: string): Promise<CampaignStore> {
  const store = await db.store.findUniqueOrThrow({ where: { id: storeId }, include: { organization: { select: { slug: true } } } });
  const address = [store.address1, store.address2, [store.city, store.provinceCode, store.zip].filter(Boolean).join(" "), store.countryCode]
    .map((line) => line?.trim())
    .filter((line): line is string => Boolean(line));
  return {
    id: store.id,
    name: store.name,
    email: store.email,
    contactEmail: store.contactEmail,
    currencyCode: store.currencyCode,
    ianaTimezone: store.ianaTimezone,
    handle: store.organization.slug,
    url: storefrontUrl(store.organization.slug),
    // a postal address is only worth printing when there is a place in it, not just a country code
    postalAddress: store.address1 && store.city ? address : null,
  };
}

/**
 * The `From:` a campaign carries — `EMAIL_FROM_MARKETING` when the merchant has one, else the
 * transactional `EMAIL_FROM`.
 *
 * The two are worth separating because mailbox providers score a sending address on what it sends:
 * bulk mail is opened less, reported more and unsubscribed from, and every one of those signals
 * lands on whatever address sent it. Sharing one address means a campaign nobody wanted can push a
 * store's order confirmations into spam, which is the one email a buyer is actually waiting for. One
 * environment variable buys two reputations; `fromHeader()` in `notifications/index.tsx` stays on
 * the transactional one, and this is the only caller of the marketing one.
 *
 * The store's name replaces the display name the same way transactional mail does, so the buyer sees
 * the shop rather than the platform; an address with no display name is passed through as written.
 */
export function campaignFrom(storeName: string) {
  const from = process.env.EMAIL_FROM_MARKETING?.trim() || process.env.EMAIL_FROM;
  if (!from) return undefined;
  return from.includes("<") ? from.replace(/^[^<]*/, `${storeName.replace(/[<>"\r\n]/g, "")} `) : from;
}

// ───────────── the featured block ─────────────

const COLLECTION_PRODUCTS = 3;

/**
 * The product or collection under the body, or null.
 *
 * Null covers three honest cases: the campaign features nothing; the featured product or collection
 * was deleted between writing and sending (the FK is ON DELETE SET NULL, so the campaign survives
 * as a body without a block); and it was unpublished, which the send path refuses up front but a
 * batch already under way must not crash on.
 */
export async function campaignBlockView(store: CampaignStore, campaign: CampaignContent): Promise<CampaignBlockView | null> {
  const base = store.url.replace(/\/$/, "");
  const m = (amount: number) => money(amount, store.currencyCode);

  if (campaign.block === "PRODUCT" && campaign.productId) {
    const row = await db.product.findFirst({ where: { id: campaign.productId, storeId: store.id, ...visible }, include: cardInclude });
    if (!row) return null;
    const card = toCard(row);
    return {
      kind: "PRODUCT",
      product: {
        title: card.title,
        url: `${base}/products/${card.handle}`,
        imageUrl: card.image?.url ?? null,
        price: m(card.price),
        compareAtPrice: card.compareAtPrice ? m(card.compareAtPrice) : null,
      },
    };
  }

  if (campaign.block === "COLLECTION" && campaign.collectionId) {
    const collection = await db.collection.findFirst({
      where: { id: campaign.collectionId, storeId: store.id, publishedAt: { not: null } },
      select: { title: true, handle: true },
    });
    if (!collection) return null;
    const rows = await db.product.findMany({
      where: { storeId: store.id, ...visible, collections: { some: { collectionId: campaign.collectionId } } },
      include: cardInclude,
      orderBy: { title: "asc" },
      take: COLLECTION_PRODUCTS,
    });
    return {
      kind: "COLLECTION",
      title: collection.title,
      url: `${base}/collections/${collection.handle}`,
      products: rows.map(toCard).map((card) => ({
        title: card.title,
        url: `${base}/products/${card.handle}`,
        imageUrl: card.image?.url ?? null,
        price: m(card.price),
        compareAtPrice: card.compareAtPrice ? m(card.compareAtPrice) : null,
      })),
    };
  }

  return null;
}

// ───────────── one recipient's email ─────────────

const placeholderValues = (store: CampaignStore, recipient: { email: string; firstName?: string | null }): PlaceholderValues => ({
  shop_name: store.name,
  customer_first_name: recipient.firstName ?? "",
  customer_email: recipient.email,
});

export type BuiltCampaignEmail = { subject: string; element: React.ReactElement; unsubscribeUrl: string };

/**
 * The email this recipient gets: their placeholders filled in, the block as it is right now, and
 * their own unsubscribe link — one signed token per (campaign, customer), so following it names
 * exactly who to unsubscribe without a login and without a customer id from the browser.
 */
export function buildCampaignEmail(store: CampaignStore, campaign: CampaignContent, recipient: CampaignRecipient, block: CampaignBlockView | null): BuiltCampaignEmail {
  const vars = placeholderValues(store, recipient);
  const unsubscribeUrl = storefrontUrl(store.handle, `/unsubscribe/${signUnsubscribeToken({ storeId: store.id, customerId: recipient.customerId, campaignId: campaign.id })}`);
  const subject = cleanSubject(interpolate(campaign.subject, vars)) || campaign.title;
  return {
    subject,
    unsubscribeUrl,
    element: (
      <CampaignEmail
        storeName={store.name}
        storeUrl={store.url}
        preheader={cleanSubject(interpolate(campaign.preheader ?? "", vars)) || subject}
        bodyHtml={interpolateHtml(campaign.bodyHtml, vars)}
        block={block}
        unsubscribeUrl={unsubscribeUrl}
        postalAddress={store.postalAddress}
      />
    ),
  };
}

// ───────────── preview and test send ─────────────

/**
 * The made-up recipient the editor previews with. The same person the notification editor's samples
 * use, so a merchant who has seen one preview recognises the other; her customer id is not a real
 * one, so the unsubscribe link in a preview verifies and then finds nobody (a 404, not a write).
 */
const SAMPLE_RECIPIENT = { customerId: "sample-customer", email: "ada@example.com", firstName: "Ada" };

export type CampaignPreview = { subject: string; html: string; to: string };

/**
 * A draft as it *would be stored*, which is what a preview and a test send owe the merchant.
 *
 * Both of them are handed an unsaved draft straight from the editor, while the body that reaches a
 * customer has been through draftData()'s sanitizeRichText() on the way into the database. Without
 * this the two differ: a merchant would preview (and mail themselves) markup the campaign will never
 * carry, and a test email would leave the system with raw <script> and <iframe> in it. Same function
 * as the write path, so "the preview is the email" stays true by construction rather than by luck.
 */
const asStored = (campaign: CampaignContent): CampaignContent => ({ ...campaign, bodyHtml: sanitizeRichText(campaign.bodyHtml) });

/** The real CampaignEmail with sample data — the exact shape previewNotificationAction returns. */
export async function renderCampaignPreview(storeId: string, draft: CampaignContent): Promise<CampaignPreview> {
  const campaign = asStored(draft);
  const store = await campaignStore(storeId);
  const block = await campaignBlockView(store, campaign);
  const { subject, element } = buildCampaignEmail(store, campaign, SAMPLE_RECIPIENT, block);
  return { subject, html: await render(element), to: SAMPLE_RECIPIENT.email };
}

/**
 * Mail the campaign to one staff address with the "[Test] " prefix, and log it as a test delivery.
 *
 * The limit is the notification editor's own TEST_SENDS_PER_MINUTE, counted over this store's test
 * CampaignDelivery rows for that address. It is a *separate* counter from the notification editor's
 * (which counts NotificationDelivery rows by subject prefix), so a merchant switching between the
 * two screens gets the allowance twice over in a minute. Known, small, and written down in
 * Appendix T rather than papered over with a shared count across two tables.
 */
export async function sendCampaignTest(storeId: string, campaignId: string, draft: CampaignContent, to: string): Promise<{ to: string }> {
  const recent = await db.campaignDelivery.count({ where: { storeId, recipient: to, test: true, createdAt: { gte: new Date(Date.now() - 60_000) } } });
  if (recent >= TEST_SENDS_PER_MINUTE) throw new UserError(`You can send ${TEST_SENDS_PER_MINUTE} test emails a minute. Wait a moment and try again.`);

  const campaign = asStored(draft);
  const store = await campaignStore(storeId);
  const block = await campaignBlockView(store, campaign);
  const { subject, element, unsubscribeUrl } = buildCampaignEmail(store, campaign, { ...SAMPLE_RECIPIENT, email: to }, block);
  const testSubject = `${TEST_SUBJECT_PREFIX}${subject}`;

  const delivery = await db.campaignDelivery.create({ data: { storeId, campaignId, customerId: null, recipient: to, test: true, status: "PENDING" }, select: { id: true } });
  try {
    const [html, text] = await Promise.all([render(element), render(element, { plainText: true })]);
    const sent = await sendEmail({
      to: [to],
      subject: testSubject,
      html,
      text,
      from: campaignFrom(store.name),
      replyTo: store.contactEmail ?? store.email,
      headers: { "List-Unsubscribe": `<${unsubscribeUrl}>` },
    });
    await db.campaignDelivery.update({ where: { id: delivery.id }, data: { status: "SENT", sentAt: new Date(), providerMessageId: sent.id ?? null } });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await db.campaignDelivery.update({ where: { id: delivery.id }, data: { status: "FAILED", error: message.slice(0, 1000) } });
    throw new UserError(`The test email couldn't be sent: ${message}`);
  }
  return { to };
}
