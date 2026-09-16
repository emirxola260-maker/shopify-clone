import Link from "next/link";
import { Boxes, ChevronRight } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { listMetaobjectDefinitions } from "@/server/modules/metaobjects";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Metaobjects" };

export default suspended(async function MetaobjectsPage({ params }: PageProps<"/store/[handle]/content/metaobjects">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { content: ["read"] });
  const definitions = await listMetaobjectDefinitions(store.id);
  const settingsHref = `/store/${handle}/settings/custom-data/metaobjects`;

  return (
    <AdminPage
      title="Metaobjects"
      subtitle="Entries of the content types you defined."
      actions={
        <Button asChild variant="outline">
          <Link href={settingsHref}>Manage definitions</Link>
        </Button>
      }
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
            action={
              <Button asChild>
                <Link href={`${settingsHref}/new`}>Add definition</Link>
              </Button>
            }
          >
            Define a kind of content first — a size chart, an ingredient, a testimonial — then add its entries here.
          </EmptyState>
        </Card>
      ) : (
        <Card padded={false}>
          <ul className="divide-y divide-[var(--p-border)]" aria-label="Metaobject types">
            {definitions.map((d) => (
              <li key={d.id}>
                <Link href={`/store/${handle}/content/metaobjects/${d.id}`} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-[var(--p-surface-hover)]">
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium">{d.name}</span>
                    <span className="block text-xs text-[var(--p-text-subdued)]">{d.entryCount === 0 ? "No entries yet" : `${d.entryCount} entr${d.entryCount === 1 ? "y" : "ies"}`}</span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-[var(--p-text-subdued)]" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </AdminPage>
  );
});
