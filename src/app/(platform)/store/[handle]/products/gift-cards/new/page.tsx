import { requireStoreOrRedirect } from "@/server/session";
import { denominationLabel } from "@/server/modules/gift-cards/admin";
import { minorUnitDigits } from "@/lib/money";
import { suspended } from "@/components/suspended";
import { giftCardPermissions } from "../_lib/access";
import { isoDate } from "../_lib/format";
import { IssueGiftCardForm } from "./issue-form";

export const metadata = { title: "Issue gift card" };

export default suspended(async function IssueGiftCardPage({ params }: PageProps<"/store/[handle]/products/gift-cards/new">) {
  const { handle } = await params;
  // issuing needs the write permission (the action re-checks it)
  const { store } = await requireStoreOrRedirect(handle, { products: ["write"] });
  const { canPickCustomers } = await giftCardPermissions(handle);
  const currency = store.currencyCode;
  const presets = [10, 25, 50, 100].map((major) => {
    const amount = major * 10 ** minorUnitDigits(currency);
    return { amount, label: denominationLabel(amount, currency) };
  });
  // request-time (the session check made this render dynamic): the earliest expiry date
  const today = isoDate(new Date());
  return <IssueGiftCardForm handle={handle} currency={currency} presets={presets} today={today} canPickCustomers={canPickCustomers} />;
});
