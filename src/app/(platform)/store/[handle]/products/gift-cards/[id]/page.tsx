import Link from "next/link";
import { notFound } from "next/navigation";
import { Gift } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { getGiftCardDetail } from "@/server/modules/gift-cards/admin";
import { customerDisplayName } from "@/lib/customers/format";
import { formatMoney } from "@/lib/money";
import { AdminPage, Card } from "@/components/admin/page";
import { suspended } from "@/components/suspended";
import { giftCardPermissions } from "../_lib/access";
import { dateTimeLabel, expiryLabel, giftCardState, isoDate, maskedCode, shortDateLabel } from "../_lib/format";
import { GiftCardStatusBadge } from "../_lib/status-badge";
import { GiftCardActions, AdjustBalanceButton } from "./gift-card-actions";
import { GiftCardDetailsForm } from "./gift-card-details-form";

export const metadata = { title: "Gift card" };

/** What a ledger row says, when its note doesn't already say it. */
function ledgerTitle(kind: "CREDIT" | "DEBIT", orderName: string | null, note: string | null) {
  if (note) return note;
  if (kind === "DEBIT") return orderName ? `Used on order ${orderName}` : "Used";
  return orderName ? `Refunded from order ${orderName}` : "Added to balance";
}

export default suspended(async function GiftCardPage({ params }: PageProps<"/store/[handle]/products/gift-cards/[id]">) {
  const { handle, id } = await params;
  const { store } = await requireStoreOrRedirect(handle, { products: ["read"] });
  if (id.length > 64) notFound();
  const detail = await getGiftCardDetail(store.id, id);
  if (!detail) notFound();
  const { card, createdByName, events } = detail;
  const { canWrite, canPickCustomers } = await giftCardPermissions(handle);

  // request-time (the session check above made this render dynamic)
  const now = new Date();
  const state = giftCardState(card, now);
  const code = maskedCode(card.lastCharacters);
  const money = (n: number) => formatMoney(n, card.currencyCode);
  const customerName = card.customer ? customerDisplayName(card.customer) : null;
  const spent = card.initialValue - card.balance;
  const zone = store.ianaTimezone;
  const defaultRecipient = card.recipientEmail
    ? { email: card.recipientEmail, who: "Recipient" }
    : card.customer?.email
      ? { email: card.customer.email, who: customerName ?? "Customer" }
      : null;

  const detailRow = (label: string, value: React.ReactNode) => (
    <div className="flex items-baseline justify-between gap-3 text-[13px]">
      <dt className="text-[var(--p-text-subdued)]">{label}</dt>
      <dd className="min-w-0 text-right">{value}</dd>
    </div>
  );

  return (
    <AdminPage
      title={
        <span className="flex items-center gap-2">
          <span className="tabular-nums">{code}</span>
          <GiftCardStatusBadge state={state} />
        </span>
      }
      subtitle={`${money(card.balance)} left of ${money(card.initialValue)} · Issued ${shortDateLabel(card.createdAt, zone)}${createdByName ? ` by ${createdByName}` : ""}`}
      backHref={`/store/${handle}/products/gift-cards`}
      actions={
        canWrite ? (
          <GiftCardActions handle={handle} giftCardId={card.id} code={code} active={card.enabled && !card.deactivatedAt} balance={card.balance} currency={card.currencyCode} defaultRecipient={defaultRecipient} />
        ) : undefined
      }
    >
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Card title="Balance" actions={canWrite ? <AdjustBalanceButton handle={handle} giftCardId={card.id} balance={card.balance} currency={card.currencyCode} /> : undefined}>
            <p className="text-2xl font-semibold tabular-nums">{money(card.balance)}</p>
            <p className="mt-1 text-[13px] text-[var(--p-text-subdued)]">
              {spent > 0 ? `${money(spent)} of ${money(card.initialValue)} used` : `Nothing used yet of ${money(card.initialValue)}`}
              {state === "expired" && card.expiresOn ? ` · Expired ${expiryLabel(card.expiresOn)}` : ""}
              {state === "deactivated" ? " · Deactivated" : ""}
            </p>
          </Card>

          <Card title="Transactions" padded={false}>
            {card.transactions.length === 0 ? (
              <p className="px-4 pb-4 text-[13px] text-[var(--p-text-subdued)]">No transactions yet.</p>
            ) : (
              <ul className="divide-y divide-[var(--p-border)]">
                {card.transactions.map((t) => (
                  <li key={t.id} className="flex items-baseline justify-between gap-3 px-4 py-2.5 text-[13px]">
                    <span className="min-w-0">
                      <span className="block truncate">{ledgerTitle(t.kind, t.order?.name ?? null, t.note)}</span>
                      <span className="block text-xs text-[var(--p-text-subdued)]">
                        {dateTimeLabel(t.createdAt, zone)}
                        {t.order && (
                          <>
                            {" · "}
                            <Link href={`/store/${handle}/orders/${t.order.id}`} className="text-[var(--p-link)] hover:underline">
                              {t.order.name}
                            </Link>
                          </>
                        )}
                      </span>
                    </span>
                    <span className={`shrink-0 font-medium tabular-nums ${t.kind === "CREDIT" ? "text-[var(--p-success-text,var(--p-text))]" : ""}`}>
                      {t.kind === "CREDIT" ? "+" : "−"}
                      {money(t.amount)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Timeline" padded={false}>
            {events.length === 0 ? (
              <p className="px-4 pb-4 text-[13px] text-[var(--p-text-subdued)]">Nothing has happened yet.</p>
            ) : (
              <ul className="divide-y divide-[var(--p-border)]">
                {events.map((e) => (
                  <li key={e.id} className="flex gap-3 px-4 py-2.5 text-[13px]">
                    <span className={`mt-1.5 size-2 shrink-0 rounded-full ${e.critical ? "bg-[var(--p-critical)]" : "bg-[var(--p-border-strong)]"}`} aria-hidden />
                    <span className="min-w-0">
                      <span className="block">{e.message}</span>
                      <span className="block text-xs text-[var(--p-text-subdued)]">
                        {dateTimeLabel(e.createdAt, zone)}
                        {e.userName ? ` · ${e.userName}` : ""}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <aside className="min-w-0 space-y-4 self-start" aria-label="Gift card details">
          <Card title="Gift card">
            <dl className="space-y-2">
              {detailRow("Code", <span className="tabular-nums">{code}</span>)}
              {detailRow("Initial value", money(card.initialValue))}
              {detailRow("Issued", <span title={dateTimeLabel(card.createdAt, zone)}>{shortDateLabel(card.createdAt, zone)}</span>)}
              {createdByName && detailRow("Issued by", createdByName)}
              {detailRow("Expires", card.expiresOn ? expiryLabel(card.expiresOn) : "No expiry")}
              {card.order && detailRow("Bought on", <Link href={`/store/${handle}/orders/${card.order.id}`} className="text-[var(--p-link)] hover:underline">{card.order.name}</Link>)}
              {card.recipientEmail && detailRow("Recipient", <span className="break-all">{card.recipientEmail}</span>)}
              {card.notificationSentAt && detailRow("Last sent", shortDateLabel(card.notificationSentAt, zone))}
            </dl>
            <p className="mt-3 flex items-start gap-1.5 text-xs text-[var(--p-text-subdued)]">
              <Gift className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              The full code is only shown when a gift card is issued. Resend it by email to share it again.
            </p>
          </Card>

          <GiftCardDetailsForm
            handle={handle}
            giftCardId={card.id}
            canWrite={canWrite}
            canPickCustomers={canPickCustomers}
            today={isoDate(now)}
            initial={{
              expires: card.expiresOn ? "date" : "never",
              expiresOn: card.expiresOn ? isoDate(card.expiresOn) : "",
              customer: card.customer ? { id: card.customer.id, name: customerName ?? card.customer.email ?? "Customer", email: card.customer.email } : null,
              note: card.note ?? "",
            }}
          />

          {card.recipientMessage && (
            <Card title="Message to the recipient">
              <p className="whitespace-pre-line text-[13px]">{card.recipientMessage}</p>
            </Card>
          )}
        </aside>
      </div>
    </AdminPage>
  );
});
