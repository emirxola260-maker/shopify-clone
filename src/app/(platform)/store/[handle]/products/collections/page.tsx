import Link from "next/link";
import { Layers } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { listCollections } from "@/server/modules/collections";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { COLUMN_LABELS, RELATION_LABELS, MONEY_COLUMNS, type RuleColumn, type RuleRelation } from "@/lib/catalog/collection-rules";
import { formatMoney } from "@/lib/money";

export const metadata = { title: "Collections" };

export default suspended(async function CollectionsPage({ params, searchParams }: PageProps<"/store/[handle]/products/collections">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { products: ["read"] });
  const q = typeof sp.q === "string" ? sp.q : undefined;
  const rows = await listCollections(store.id, { q });
  const create = (
    <Button asChild>
      <Link href={`/store/${handle}/products/collections/new`}>Create collection</Link>
    </Button>
  );
  if (rows.length === 0 && !q) {
    return (
      <AdminPage title="Collections">
        <Card padded={false}>
          <EmptyState
            heading="Group your products into categories"
            action={create}
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <Layers className="size-6 text-[var(--p-text-subdued)]" />
              </span>
            }
          >
            Use collections to organize your products into categories and galleries for your online store.
          </EmptyState>
        </Card>
      </AdminPage>
    );
  }
  const describe = (r: (typeof rows)[number]) =>
    r.type === "CUSTOM"
      ? "Manual"
      : r.rules
          .map((rule) => {
            const cond = MONEY_COLUMNS.has(rule.column as RuleColumn) && rule.condition ? formatMoney(Number(rule.condition), store.currencyCode) : rule.condition;
            return `${COLUMN_LABELS[rule.column as RuleColumn]} ${RELATION_LABELS[rule.relation as RuleRelation]} ${cond}`.trim();
          })
          .join(r.appliedDisjunctively ? " or " : " and ");
  return (
    <AdminPage title="Collections" actions={create}>
      <div className="p-card overflow-hidden">
        <form className="border-b border-[var(--p-border)] p-2">
          <input name="q" defaultValue={q} placeholder="Search collections" aria-label="Search collections" className="h-8 w-full rounded-md border border-[var(--p-border-strong)] px-3 text-[13px]" />
        </form>
        <table className="w-full text-[13px]">
          <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
            <tr>
              <th className="px-3 py-2 font-medium">Title</th>
              <th className="px-2 py-2 font-medium">Products</th>
              <th className="px-2 py-2 font-medium">Product conditions</th>
              <th className="px-2 py-2 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-[var(--p-border)] hover:bg-[var(--p-surface-hover)]">
                <td className="px-3 py-2">
                  <Link href={`/store/${handle}/products/collections/${r.id}`} className="flex items-center gap-3 font-medium hover:underline">
                    <span className="size-10 shrink-0 overflow-hidden rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {r.imageUrl && <img src={r.imageUrl} alt="" className="h-full w-full object-cover" />}
                    </span>
                    {r.title}
                  </Link>
                </td>
                <td className="px-2 py-2 text-[var(--p-text-subdued)]">{r.productsCount}</td>
                <td className="max-w-md truncate px-2 py-2 text-[var(--p-text-subdued)]">{describe(r)}</td>
                <td className="px-2 py-2">{r.published ? <StatusBadge tone="success">Published</StatusBadge> : <StatusBadge>Hidden</StatusBadge>}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={4} className="px-4 py-10 text-center text-[var(--p-text-subdued)]">No collections match “{q}”.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </AdminPage>
  );
});
