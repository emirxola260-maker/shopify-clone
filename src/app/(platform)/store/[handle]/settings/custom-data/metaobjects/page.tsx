import Link from "next/link";
import { Boxes, ChevronRight } from "lucide-react";
import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { listMetaobjectDefinitions } from "@/server/modules/metaobjects";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Metaobjects" };

export default suspended(async function MetaobjectDefinitionsPage({ params }: PageProps<"/store/[handle]/settings/custom-data/metaobjects">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const [definitions, canWrite] = await Promise.all([
    listMetaobjectDefinitions(store.id),
    requireStore(handle, { settings: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  const base = `/store/${handle}/settings/custom-data/metaobjects`;
  const addButton = (
    <Button asChild>
      <Link href={`${base}/new`}>Add definition</Link>
    </Button>
  );

  return (
    <AdminPage
      title="Metaobjects"
      subtitle="Your own kinds of content — size charts, ingredients, testimonials — that products and pages can link to."
      backHref={`/store/${handle}/settings/custom-data`}
      actions={canWrite && definitions.length > 0 ? addButton : undefined}
    >
      {definitions.length === 0 ? (
        <Card padded={false}>
          <EmptyState
            heading="No metaobject definitions yet"
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <Boxes className="size-6 text-[var(--p-text-subdued)]" />
              </span>
            }
            action={canWrite ? addButton : undefined}
          >
            A definition describes one kind of content and the fields it has. You then add entries under Content › Metaobjects and link to them from a product, a page or a theme.
          </EmptyState>
        </Card>
      ) : (
        <Card padded={false}>
          <ul className="divide-y divide-[var(--p-border)]" aria-label="Metaobject definitions">
            {definitions.map((d) => (
              <li key={d.id}>
                <Link href={`${base}/${d.id}`} className="flex items-start justify-between gap-3 px-4 py-3 hover:bg-[var(--p-surface-hover)]">
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium">{d.name}</span>
                    <span className="block font-mono text-xs text-[var(--p-text-subdued)]">{d.type}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-1.5">
                      <StatusBadge>
                        {d.fields.length} field{d.fields.length === 1 ? "" : "s"}
                      </StatusBadge>
                      <span className="text-xs text-[var(--p-text-subdued)]">{d.entryCount === 0 ? "No entries yet" : `${d.entryCount} entr${d.entryCount === 1 ? "y" : "ies"}`}</span>
                    </span>
                  </span>
                  <ChevronRight className="mt-0.5 size-4 shrink-0 text-[var(--p-text-subdued)]" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </AdminPage>
  );
});
