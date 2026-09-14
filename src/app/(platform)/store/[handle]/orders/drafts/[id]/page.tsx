import { notFound } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { getDraftOrderForEdit } from "@/server/modules/draft-orders";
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
    />
  );
});
