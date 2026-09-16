import { notFound } from "next/navigation";
import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { getMetaobject } from "@/server/modules/metaobjects";
import { suspended } from "@/components/suspended";
import { MetaobjectEntryForm } from "../../entry-form";

export const metadata = { title: "Metaobject entry" };

export default suspended(async function MetaobjectEntryPage({ params }: PageProps<"/store/[handle]/content/metaobjects/[definitionId]/[entryId]">) {
  const { handle, definitionId, entryId } = await params;
  if (definitionId.length > 64 || entryId.length > 64) notFound();
  const { store } = await requireStoreOrRedirect(handle, { content: ["read"] });
  const [loaded, canWrite] = await Promise.all([
    getMetaobject(store.id, entryId),
    requireStore(handle, { content: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  if (!loaded || loaded.definition.id !== definitionId) notFound();
  const { entry, definition } = loaded;
  return (
    <MetaobjectEntryForm
      handle={handle}
      definition={{ id: definition.id, name: definition.name, type: definition.type, fields: definition.fields }}
      entryId={entry.id}
      canWrite={canWrite}
      initial={{ handle: entry.handle, publishStatus: entry.publishStatus, fields: entry.fields }}
    />
  );
});
