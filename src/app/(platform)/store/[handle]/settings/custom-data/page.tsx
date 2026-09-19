import Link from "next/link";
import { Boxes, ChevronRight, Database } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { definitionCounts } from "@/server/modules/metafields/definitions";
import { OWNERS } from "@/lib/metafields/owners";
import { AdminPage, Card } from "@/components/admin/page";
import { StatusBadge } from "@/components/admin/fields";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Custom data" };

export default suspended(async function CustomDataPage({ params }: PageProps<"/store/[handle]/settings/custom-data">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const counts = await definitionCounts(store.id);
  const base = `/store/${handle}/settings/custom-data`;

  return (
    <AdminPage title="Custom data" subtitle="Add your own fields to the things your store already has, then fill them in on each product, customer or order.">
      <div className="space-y-4">
      <Card padded={false}>
        <ul className="divide-y divide-[var(--p-border)]">
          {OWNERS.map((owner) => {
            const count = counts[owner.type];
            const row = (
              <>
                <span className="flex min-w-0 items-center gap-3">
                  <Database className="size-4 shrink-0 text-[var(--p-text-subdued)]" aria-hidden />
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium">{owner.label}</span>
                    <span className="block text-xs text-[var(--p-text-subdued)]">
                      {count === 0 ? "No definitions yet" : `${count} definition${count === 1 ? "" : "s"}`}
                      {/* `available` means there is a page that renders the card — a variant has an
                          admin screen (the product form's variant dialog) and still nowhere to fill
                          these in, so the sentence is about the fields, not about the resource */}
                      {owner.available ? "" : " · no place to fill these in yet"}
                    </span>
                  </span>
                </span>
                {owner.available ? (
                  <ChevronRight className="size-4 shrink-0 text-[var(--p-text-subdued)]" aria-hidden />
                ) : (
                  <StatusBadge>Coming later</StatusBadge>
                )}
              </>
            );
            return (
              <li key={owner.type}>
                {owner.available ? (
                  <Link href={`${base}/${owner.slug}`} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-[var(--p-surface-hover)]">
                    {row}
                  </Link>
                ) : (
                  <span className="flex items-center justify-between gap-3 px-4 py-3 opacity-70">{row}</span>
                )}
              </li>
            );
          })}
        </ul>
      </Card>

      <Card padded={false}>
        <ul className="divide-y divide-[var(--p-border)]">
          <li>
            <Link href={`${base}/metaobjects`} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-[var(--p-surface-hover)]">
              <span className="flex min-w-0 items-center gap-3">
                <Boxes className="size-4 shrink-0 text-[var(--p-text-subdued)]" aria-hidden />
                <span className="min-w-0">
                  <span className="block text-[13px] font-medium">Metaobjects</span>
                  <span className="block text-xs text-[var(--p-text-subdued)]">Your own kinds of content, with their own fields and entries</span>
                </span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-[var(--p-text-subdued)]" aria-hidden />
            </Link>
          </li>
        </ul>
      </Card>
      </div>
    </AdminPage>
  );
});
