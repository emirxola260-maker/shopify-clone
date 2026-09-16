import Link from "next/link";
import { Gift } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { db } from "@/server/db";
import { listGiftCards, type GiftCardListQuery } from "@/server/modules/gift-cards";
import { denominationLabel, listGiftCardProducts } from "@/server/modules/gift-cards/admin";
import { customerDisplayName } from "@/lib/customers/format";
import { storefrontUrl } from "@/lib/hosts";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { giftCardPermissions } from "./_lib/access";
import { dateTimeLabel, expiryLabel, giftCardState, maskedCode, shortDateLabel } from "./_lib/format";
import type { GiftCardProductRow, GiftCardRow } from "./_lib/types";
import { GiftCardsIndex, type GiftCardsTab } from "./gift-cards-index";
import { CreateGiftCardProductButton, GiftCardProductsCard } from "./gift-card-products";
import { GiftCardSettingsCard } from "./gift-card-settings";

export const metadata = { title: "Gift cards" };

/** URL tab → the service's status filter. */
const TAB_STATUS: Record<GiftCardsTab, NonNullable<GiftCardListQuery["status"]>> = { all: "all", active: "enabled", deactivated: "disabled", expired: "expired", empty: "empty" };
const isTab = (v: string | undefined): v is GiftCardsTab => v !== undefined && Object.hasOwn(TAB_STATUS, v);

export default suspended(async function GiftCardsPage({ params, searchParams }: PageProps<"/store/[handle]/products/gift-cards">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { products: ["read"] });
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);

  const status = str("status");
  const tab: GiftCardsTab = isTab(status) ? status : "all";
  const q = str("q")?.trim().slice(0, 100) ?? "";
  const page = Math.min(10_000, Math.max(1, Math.floor(Number(str("page") ?? 1)) || 1));

  const [storeTotal, result, products, { canWrite, canManageSettings }] = await Promise.all([
    db.giftCard.count({ where: { storeId: store.id } }),
    listGiftCards(store.id, { q: q || undefined, status: TAB_STATUS[tab], page }),
    listGiftCardProducts(store.id),
    giftCardPermissions(handle),
  ]);

  // request-time: the session check above already made this render dynamic
  const now = new Date();
  const rows: GiftCardRow[] = result.rows.map((c) => ({
    id: c.id,
    code: maskedCode(c.lastCharacters),
    state: giftCardState(c, now),
    customer: c.customer ? customerDisplayName(c.customer) : null,
    recipient: c.recipientEmail,
    issued: shortDateLabel(c.createdAt, store.ianaTimezone),
    issuedTitle: dateTimeLabel(c.createdAt, store.ianaTimezone),
    expires: c.expiresOn ? expiryLabel(c.expiresOn) : null,
    initialValue: c.initialValue,
    balance: c.balance,
    currency: c.currencyCode,
  }));
  const productRows: GiftCardProductRow[] = products.map((p) => ({
    id: p.id,
    title: p.title,
    status: p.status,
    denominations: p.variants.map((v) => denominationLabel(v.price, store.currencyCode)),
    imageUrl: p.featuredMedia?.mediaFile.url ?? null,
    imageAlt: p.featuredMedia?.alt ?? p.featuredMedia?.mediaFile.alt ?? null,
    storefrontUrl: p.status === "ACTIVE" && p.publishedAt ? storefrontUrl(handle, `/products/${p.handle}`) : null,
  }));

  const issueButton = (
    <Button asChild>
      <Link href={`/store/${handle}/products/gift-cards/new`}>Issue gift card</Link>
    </Button>
  );
  const empty = storeTotal === 0;

  return (
    <AdminPage title="Gift cards" actions={canWrite && !empty ? issueButton : undefined}>
      <div className="space-y-4">
        {empty ? (
          <Card padded={false}>
            <EmptyState
              heading="Start selling gift cards"
              image={
                <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                  <Gift className="size-6 text-[var(--p-text-subdued)]" />
                </span>
              }
              action={
                canWrite ? (
                  <>
                    {issueButton}
                    <CreateGiftCardProductButton handle={handle} currency={store.currencyCode} variant="outline" />
                  </>
                ) : undefined
              }
            >
              Sell gift cards in your online store, or issue one yourself as a refund, a thank-you or a prize. Customers pay with them at checkout.
            </EmptyState>
          </Card>
        ) : (
          <GiftCardsIndex handle={handle} rows={rows} total={result.total} page={result.page} pageSize={result.pageSize} q={q} tab={tab} />
        )}
        {(!empty || productRows.length > 0) && <GiftCardProductsCard handle={handle} currency={store.currencyCode} products={productRows} canWrite={canWrite} showCreate={!empty} />}
        <GiftCardSettingsCard handle={handle} accepted={store.giftCardsEnabled} canManage={canManageSettings} />
      </div>
    </AdminPage>
  );
});
