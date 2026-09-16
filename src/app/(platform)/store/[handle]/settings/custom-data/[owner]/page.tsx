import Link from "next/link";
import { notFound } from "next/navigation";
import { Database } from "lucide-react";
import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { listDefinitions } from "@/server/modules/metafields/definitions";
import { ownerBySlug } from "@/lib/metafields/owners";
import { typeLabel } from "@/lib/metafields/types";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { DefinitionsList } from "./definitions-list";

export const metadata = { title: "Custom data" };

export default suspended(async function OwnerDefinitionsPage({ params }: PageProps<"/store/[handle]/settings/custom-data/[owner]">) {
  const { handle, owner: slug } = await params;
  const owner = ownerBySlug(slug);
  if (!owner || !owner.available) notFound();
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const [definitions, canWrite] = await Promise.all([
    listDefinitions(store.id, owner.type),
    requireStore(handle, { settings: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  const base = `/store/${handle}/settings/custom-data`;
  const addButton = (
    <Button asChild>
      <Link href={`${base}/${owner.slug}/new`}>Add definition</Link>
    </Button>
  );

  return (
    <AdminPage title={owner.label} subtitle={`Custom fields every ${owner.singular} in this store can carry.`} backHref={base} actions={canWrite && definitions.length > 0 ? addButton : undefined}>
      {definitions.length === 0 ? (
        <Card padded={false}>
          <EmptyState
            heading={`No ${owner.singular} definitions yet`}
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <Database className="size-6 text-[var(--p-text-subdued)]" />
              </span>
            }
            action={canWrite ? addButton : undefined}
          >
            A definition gives every {owner.singular} the same extra field — a care guide, a delivery window, a rating — with a type that decides what can be entered.
          </EmptyState>
        </Card>
      ) : (
        <DefinitionsList
          handle={handle}
          ownerSlug={owner.slug}
          canWrite={canWrite}
          definitions={definitions.map((d) => ({
            id: d.id,
            name: d.name,
            namespace: d.namespace,
            key: d.key,
            type: typeLabel(d.type),
            pinned: d.pinnedPosition !== null,
            storefrontAccess: d.storefrontAccess,
            valueCount: d.valueCount,
          }))}
        />
      )}
    </AdminPage>
  );
});
