import { notFound } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { getDiscountForEdit } from "@/server/modules/discounts";
import { suspended } from "@/components/suspended";
import { DiscountForm } from "../discount-form";
import { serializeInput } from "../form-model";

export const metadata = { title: "Edit discount" };

export default suspended(async function EditDiscountPage({ params }: PageProps<"/store/[handle]/discounts/[id]">) {
  const { handle, id } = await params;
  const { store } = await requireStoreOrRedirect(handle, { discounts: ["read"] });
  const d = await getDiscountForEdit(store.id, id);
  if (!d) notFound();
  const initial = serializeInput(d.input);
  return (
    <DiscountForm
      key={JSON.stringify(initial)}
      handle={handle}
      currency={store.currencyCode}
      discountId={d.id}
      initial={initial}
      labels={d.labels}
      status={d.status}
      usageCount={d.usageCount}
      totalSales={d.totalSales}
    />
  );
});
