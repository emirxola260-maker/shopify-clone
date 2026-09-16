import { notFound } from "next/navigation";
import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { getMetaobjectDefinition } from "@/server/modules/metaobjects";
import { suspended } from "@/components/suspended";
import { MetaobjectDefinitionForm } from "../definition-form";

export const metadata = { title: "Metaobject definition" };

export default suspended(async function MetaobjectDefinitionPage({ params }: PageProps<"/store/[handle]/settings/custom-data/metaobjects/[id]">) {
  const { handle, id } = await params;
  if (id.length > 64) notFound();
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const [definition, canWrite] = await Promise.all([
    getMetaobjectDefinition(store.id, id),
    requireStore(handle, { settings: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  if (!definition) notFound();

  return (
    <MetaobjectDefinitionForm
      handle={handle}
      definitionId={definition.id}
      entryCount={definition.entryCount}
      canWrite={canWrite}
      initial={{
        type: definition.type,
        name: definition.name,
        description: definition.description ?? "",
        displayNameKey: definition.displayNameKey ?? "",
        fields: definition.fields.map((f) => ({ key: f.key, name: f.name, description: f.description ?? "", type: f.type, required: f.required })),
      }}
    />
  );
});
