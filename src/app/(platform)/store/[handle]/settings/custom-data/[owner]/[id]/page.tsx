import { notFound } from "next/navigation";
import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { getDefinition } from "@/server/modules/metafields/definitions";
import { ownerBySlug } from "@/lib/metafields/owners";
import { resolveType } from "@/lib/metafields/types";
import { suspended } from "@/components/suspended";
import { DefinitionForm } from "../definition-form";

export const metadata = { title: "Definition" };

export default suspended(async function DefinitionPage({ params }: PageProps<"/store/[handle]/settings/custom-data/[owner]/[id]">) {
  const { handle, owner: slug, id } = await params;
  const owner = ownerBySlug(slug);
  if (!owner || !owner.available || id.length > 64) notFound();
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const [definition, canWrite] = await Promise.all([
    getDefinition(store.id, id),
    requireStore(handle, { settings: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  if (!definition || definition.ownerType !== owner.type) notFound();
  const type = resolveType(definition.type);

  return (
    <DefinitionForm
      handle={handle}
      ownerSlug={owner.slug}
      ownerLabel={owner.label}
      definitionId={definition.id}
      valueCount={definition.valueCount}
      canWrite={canWrite}
      initial={{
        name: definition.name,
        namespace: definition.namespace,
        key: definition.key,
        description: definition.description ?? "",
        base: type?.base ?? "single_line_text_field",
        list: type?.list ?? false,
        storefrontAccess: definition.storefrontAccess,
        pinned: definition.pinnedPosition !== null,
        validations: definition.validations,
      }}
    />
  );
});
