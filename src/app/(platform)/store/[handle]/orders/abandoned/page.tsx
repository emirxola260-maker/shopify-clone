import Link from "next/link";
import { ChevronLeft, ChevronRight, ShoppingBag } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { listAbandonedCheckouts } from "@/server/modules/orders/queries";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { formatMoney } from "@/lib/money";
import { countryName, listDateLabel, longDateLabel } from "../_lib/format";
import { Badge } from "../_lib/status-badges";
import { checkoutRef, recoveryStatus } from "./format";

export const metadata = { title: "Abandoned checkouts" };

function PageButton({ href, label, children }: { href: string | null; label: string; children: React.ReactNode }) {
  if (!href)
    return (
      <Button variant="outline" size="icon-sm" aria-label={label} disabled>
        {children}
      </Button>
    );
  return (
    <Button variant="outline" size="icon-sm" asChild>
      <Link href={href} aria-label={label}>
        {children}
      </Link>
    </Button>
  );
}

export default suspended(async function AbandonedCheckoutsPage({ params, searchParams }: PageProps<"/store/[handle]/orders/abandoned">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { orders: ["read"] });
  const page = Math.max(1, Number(typeof sp.page === "string" ? sp.page : 1) || 1);
  const result = await listAbandonedCheckouts(store.id, { page });
  const base = `/store/${handle}/orders/abandoned`;

  if (result.total === 0) {
    return (
      <AdminPage title="Abandoned checkouts">
        <Card padded={false}>
          <EmptyState
            heading="Abandoned checkouts will show here"
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <ShoppingBag className="size-6 text-[var(--p-text-subdued)]" aria-hidden />
              </span>
            }
            action={
              <Button variant="outline" asChild>
                <Link href={`/store/${handle}/settings/checkout`}>Recovery email settings</Link>
              </Button>
            }
          >
            When a shopper enters their email at checkout and leaves without paying, the checkout lands here so you can send them a link straight back to their cart.
          </EmptyState>
        </Card>
      </AdminPage>
    );
  }

  // request-time: the session check above already made this render dynamic
  const now = new Date();
  const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
  const from = result.rows.length ? (result.page - 1) * result.pageSize + 1 : 0;
  const to = result.rows.length ? from + result.rows.length - 1 : 0;
  const pageHref = (p: number) => (p <= 1 ? base : `${base}?page=${p}`);

  return (
    <AdminPage title="Abandoned checkouts" subtitle="Checkouts where the shopper shared their email but didn't complete the purchase.">
      <div className="p-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
              <tr>
                <th className="whitespace-nowrap px-4 py-2 font-medium">Checkout</th>
                <th className="whitespace-nowrap px-2 py-2 font-medium">Date</th>
                <th className="whitespace-nowrap px-2 py-2 font-medium">Placed by</th>
                <th className="whitespace-nowrap px-2 py-2 font-medium">Region</th>
                <th className="whitespace-nowrap px-2 py-2 font-medium">Recovery email</th>
                <th className="whitespace-nowrap px-2 py-2 pr-4 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody>
              {result.rows.map((c) => {
                const status = recoveryStatus(c);
                const started = c.startedAt ?? now;
                return (
                  <tr key={c.id} className="border-t border-[var(--p-border)] hover:bg-[var(--p-surface-hover)]">
                    <td className="whitespace-nowrap px-4 py-2">
                      <Link href={`${base}/${c.id}`} className="font-semibold hover:underline" title={c.items.join("\n")}>
                        {checkoutRef(c.id)}
                      </Link>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-[var(--p-text-subdued)]" title={longDateLabel(started, store.ianaTimezone)}>
                      {listDateLabel(started, now, store.ianaTimezone)}
                    </td>
                    <td className="max-w-64 px-2 py-2">
                      {c.name ? <div className="truncate">{c.name}</div> : null}
                      {c.email ? (
                        <div className={c.name ? "truncate text-xs text-[var(--p-text-subdued)]" : "truncate"}>{c.email}</div>
                      ) : (
                        !c.name && <span className="text-[var(--p-text-subdued)]">No contact information</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-[var(--p-text-subdued)]">{countryName(c.country) || "—"}</td>
                    <td className="px-2 py-2">
                      <Badge tone={status.tone}>{status.label}</Badge>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 pr-4 text-right tabular-nums">{formatMoney(c.total, c.currencyCode)}</td>
                  </tr>
                );
              })}
              {result.rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-14 text-center text-[var(--p-text-subdued)]">
                    No abandoned checkouts on this page.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-[var(--p-border)] px-4 py-2">
          <span className="text-xs text-[var(--p-text-subdued)]">
            {result.rows.length ? `${from}–${to} of ${result.total}` : `0 of ${result.total}`} checkout{result.total === 1 ? "" : "s"}
          </span>
          <div className="flex items-center gap-1">
            <PageButton href={page > 1 ? pageHref(Math.min(page - 1, pages)) : null} label="Previous page">
              <ChevronLeft />
            </PageButton>
            <PageButton href={page < pages ? pageHref(page + 1) : null} label="Next page">
              <ChevronRight />
            </PageButton>
          </div>
        </div>
      </div>
    </AdminPage>
  );
});
