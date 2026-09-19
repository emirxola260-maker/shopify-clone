import { notFound } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { isoDate } from "@/lib/dates";
import { getDraftOrderForEdit } from "@/server/modules/draft-orders";
import { MetafieldsCard } from "@/components/admin/metafields/metafields-card";
import { loadMetafieldCard } from "@/server/modules/metafields/card";
import { suspended } from "@/components/suspended";
import { orderPermissions } from "../../_lib/access";
import { longDateLabel } from "../../_lib/format";
import { DraftEditor } from "../draft-editor";

export const metadata = { title: "Draft order" };

export default suspended(async function DraftOrderPage({ params }: PageProps<"/store/[handle]/orders/drafts/[id]">) {
  const { handle, id } = await params;
  const { store } = await requireStoreOrRedirect(handle, { orders: ["read"] });
  const [draft, { canWrite }] = await Promise.all([getDraftOrderForEdit(store.id, id), orderPermissions(handle)]);
  if (!draft) notFound();
  const metafields = await loadMetafieldCard(store.id, "DRAFTORDER", draft.id);
  return (
    <DraftEditor
      // a fresh editor whenever the saved draft changes (after save, invoice or completion)
      key={draft.updatedAt.toISOString()}
      handle={handle}
      canWrite={canWrite}
      currency={draft.currencyCode}
      draftId={draft.id}
      name={draft.name}
      status={draft.status}
      createdLabel={longDateLabel(draft.createdAt, store.ianaTimezone)}
      invoiceUrl={draft.status === "COMPLETED" ? null : draft.invoiceUrl}
      invoiceSentLabel={draft.invoiceSentAt ? longDateLabel(draft.invoiceSentAt, store.ianaTimezone) : null}
      order={draft.order}
      initial={draft.state}
      taxContext={draft.taxContext}
      defaultCountry={draft.defaultCountry}
      today={isoDate(new Date())}
      metafields={
        <MetafieldsCard
          handle={handle}
          ownerType="DRAFTORDER"
          ownerId={draft.id}
          fields={metafields}
          currency={draft.currencyCode}
          // `orders:write` and nothing else, which is exactly what the action behind the card checks.
          // A completed draft freezes its *contents* server-side (draft-orders/index.ts refuses the
          // edit, the invoice and the completion), but its custom data is merchant notes and the
          // service allows them — so this card stays writable rather than looking frozen while a
          // crafted call would still go through.
          canWrite={canWrite}
          settingsHref={`/store/${handle}/settings/custom-data/draft-orders`}
        />
      }
    />
  );
});
