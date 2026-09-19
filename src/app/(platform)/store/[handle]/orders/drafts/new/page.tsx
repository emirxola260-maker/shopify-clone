import { requireStoreOrRedirect } from "@/server/session";
import { isoDate } from "@/lib/dates";
import { getNewDraftContext } from "@/server/modules/draft-orders";
import { emptyDraftEditorState } from "@/server/modules/draft-orders/types";
import { suspended } from "@/components/suspended";
import { DraftEditor } from "../draft-editor";

export const metadata = { title: "Create order" };

export default suspended(async function NewDraftOrderPage({ params }: PageProps<"/store/[handle]/orders/drafts/new">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { orders: ["write"] });
  const ctx = await getNewDraftContext(store.id);
  return (
    <DraftEditor
      handle={handle}
      // the page itself requires the write permission
      canWrite
      currency={ctx.currencyCode}
      draftId={null}
      name={null}
      status={null}
      createdLabel={null}
      invoiceUrl={null}
      invoiceSentLabel={null}
      order={null}
      initial={emptyDraftEditorState()}
      taxContext={ctx.taxContext}
      defaultCountry={ctx.defaultCountry}
      today={isoDate(new Date())}
    />
  );
});
