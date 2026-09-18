import { BadgePercent } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { listDiscounts } from "@/server/modules/discounts";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { suspended } from "@/components/suspended";
import { CreateDiscountButton } from "./create-discount-dialog";
import { DiscountsIndex, type DiscountRow } from "./discounts-index";
import { countDiscounts, discountCustomerCounts, discountItemCounts } from "./queries";
import { compactSummary } from "./summary";

export const metadata = { title: "Discounts" };

const TAB_STATUS = { active: "ACTIVE", scheduled: "SCHEDULED", expired: "EXPIRED" } as const;

export default suspended(async function DiscountsPage({ params, searchParams }: PageProps<"/store/[handle]/discounts">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { discounts: ["read"] });
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const tab = (Object.keys(TAB_STATUS) as (keyof typeof TAB_STATUS)[]).find((t) => t === str("status"));
  const q = str("q")?.trim() || undefined;

  const [total, matching] = await Promise.all([countDiscounts(store.id), listDiscounts(store.id, { q })]);
  // Tabs filter on the status computed for each row rather than listDiscounts' status option:
  // its ACTIVE clause replaces the search clause (both are `OR`), so searching the Active tab
  // returned every active discount; and a row's badge now always matches the tab it is in.
  const discounts = tab ? matching.filter((d) => d.status === TAB_STATUS[tab]) : matching;

  if (total === 0) {
    return (
      <AdminPage title="Discounts">
        <Card padded={false}>
          <EmptyState
            heading="Manage discounts and promotions"
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <BadgePercent className="size-6 text-[var(--p-text-subdued)]" />
              </span>
            }
            action={<CreateDiscountButton handle={handle} />}
          >
            Create discount codes customers enter at checkout, or automatic discounts that apply on their own. Take an amount off products or whole orders, run buy X get Y offers,
            or waive shipping, with optional minimums, customer eligibility, usage limits and active dates.
          </EmptyState>
        </Card>
      </AdminPage>
    );
  }

  const ids = discounts.map((d) => d.id);
  const [itemCounts, customerCounts] = await Promise.all([discountItemCounts(store.id, ids), discountCustomerCounts(store.id, ids)]);
  const rows: DiscountRow[] = discounts.map((d) => {
    const items = itemCounts[d.id] ?? { gets: { products: 0, collections: 0 }, buys: { products: 0, collections: 0 } };
    return {
      id: d.id,
      title: d.method === "CODE" ? (d.code ?? d.title) : d.title,
      method: d.method,
      kind: d.kind,
      status: d.status,
      usageCount: d.usageCount,
      usageLimit: d.usageLimit,
      summary: compactSummary(
        {
          kind: d.kind,
          valueType: d.valueType ?? "PERCENTAGE",
          percentageBps: d.percentageBps,
          amount: d.amount,
          appliesOnEachItem: d.appliesOnEachItem,
          gets: { type: d.customerGetsItemsType, ...items.gets },
          getsQuantity: d.customerGetsQuantity,
          buys: d.customerBuysItemsType ? { type: d.customerBuysItemsType, ...items.buys } : null,
          buysValueType: d.customerBuysValueType ?? "QUANTITY",
          buysQuantity: d.customerBuysQuantity,
          buysAmount: d.customerBuysAmount,
          usesPerOrderLimit: d.usesPerOrderLimit,
          minimumRequirementType: d.minimumRequirementType,
          minimumSubtotal: d.minimumSubtotal,
          minimumQuantity: d.minimumQuantity,
          customerSelectionType: d.customerSelectionType,
          customers: customerCounts[d.id] ?? 0,
          usageLimit: d.usageLimit,
          appliesOncePerCustomer: d.appliesOncePerCustomer,
          destinationSelectionType: d.destinationSelectionType,
          countries: d.destinationCountryCodes,
          includeRestOfWorld: d.includeRestOfWorld,
          maximumShippingPrice: d.maximumShippingPrice,
          combinesWithProductDiscounts: d.combinesWithProductDiscounts,
          combinesWithOrderDiscounts: d.combinesWithOrderDiscounts,
          combinesWithShippingDiscounts: d.combinesWithShippingDiscounts,
        },
        store.currencyCode,
      ),
    };
  });

  return (
    <AdminPage title="Discounts" actions={<CreateDiscountButton handle={handle} />}>
      {/* keyed by the URL filters so the search box follows back/forward navigation */}
      <DiscountsIndex key={`${tab ?? "all"}|${q ?? ""}`} handle={handle} rows={rows} tab={tab ?? "all"} q={q ?? ""} />
    </AdminPage>
  );
});
