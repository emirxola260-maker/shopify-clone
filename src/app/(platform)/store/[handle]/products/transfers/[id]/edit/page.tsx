import { notFound, redirect } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { listLocations } from "@/server/modules/inventory";
import { getTransferDetail, transferAvailability } from "@/server/modules/inventory/transfers";
import { transferIsEditable } from "@/lib/commerce/transfers";
import { isoDate } from "@/lib/dates";
import { suspended } from "@/components/suspended";
import { TransferForm } from "../../new/transfer-form";

export const metadata = { title: "Edit transfer" };

/**
 * Editing a draft. Only a DRAFT can be edited — PENDING freezes the lines and a shipment has
 * already written them into stock — so a transfer past that is sent back to its own page rather
 * than shown a form whose save would be refused.
 */
export default suspended(async function EditTransferPage({ params }: PageProps<"/store/[handle]/products/transfers/[id]/edit">) {
  const { handle, id } = await params;
  const { store } = await requireStoreOrRedirect(handle, { products: ["write"] });
  if (id.length > 64) notFound();
  const detail = await getTransferDetail(store.id, id);
  if (!detail) notFound();
  if (!transferIsEditable(detail.transfer.status)) redirect(`/store/${handle}/products/transfers/${id}`);

  const [locations, availability] = await Promise.all([
    // Every location, not just the active ones: a leg deactivated after the draft was written would
    // otherwise leave its select with a value no option matches, so the browser would show it blank
    // while the form still held the real id. It is listed as "(inactive)" instead, and saving it is
    // refused by name.
    listLocations(store.id),
    // what the origin holds of the lines as they stand, so the form opens with real numbers
    transferAvailability(
      store.id,
      detail.transfer.originLocationId,
      detail.transfer.lineItems.map((l) => l.inventoryItem.variant?.id ?? ""),
    ),
  ]);

  return (
    <TransferForm
      handle={handle}
      currency={store.currencyCode}
      locations={locations
        .filter((l) => l.isActive || l.id === detail.transfer.originLocationId || l.id === detail.transfer.destinationLocationId)
        .map((l) => ({ id: l.id, name: l.name, inactive: !l.isActive }))}
      transferId={detail.transfer.id}
      initial={{
        originLocationId: detail.transfer.originLocationId,
        destinationLocationId: detail.transfer.destinationLocationId,
        referenceName: detail.transfer.referenceName ?? "",
        expectedArrivalOn: detail.transfer.expectedArrivalOn ? isoDate(detail.transfer.expectedArrivalOn) : "",
        note: detail.transfer.note ?? "",
        lines: detail.transfer.lineItems.map((l) => ({
          variantId: l.inventoryItem.variant?.id ?? "",
          title: l.title,
          variantTitle: l.variantTitle,
          sku: l.sku,
          imageUrl: null,
          quantity: l.quantity,
          available: availability[l.inventoryItem.variant?.id ?? ""] ?? 0,
        })),
      }}
    />
  );
});
