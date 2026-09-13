import { redirect } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { suspended } from "@/components/suspended";
import { DISCOUNT_KINDS } from "@/lib/schemas/discount";
import { DiscountForm } from "../discount-form";
import { blankDiscount } from "../form-model";

export const metadata = { title: "Create discount" };

export default suspended(async function NewDiscountPage({ params, searchParams }: PageProps<"/store/[handle]/discounts/new">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { discounts: ["write"] });
  const kind = DISCOUNT_KINDS.find((k) => k === sp.kind);
  if (!kind) redirect(`/store/${handle}/discounts`);
  // request-time: the session check above already made this render dynamic
  const startsAt = new Date().toISOString();
  return <DiscountForm key={kind} handle={handle} currency={store.currencyCode} discountId={null} initial={blankDiscount(kind, startsAt)} />;
});
