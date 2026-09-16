import { notFound } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { getMetaobjectDefinition } from "@/server/modules/metaobjects";
import { suspended } from "@/components/suspended";
import { MetaobjectEntryForm } from "../../entry-form";

export const metadata = { title: "New entry" };

export default suspended(async function NewMetaobjectEntryPage({ params }: PageProps<"/store/[handle]/content/metaobjects/[definitionId]/new">) {
  const { handle, definitionId } = await params;
  if (definitionId.length > 64) notFound();
  const { store } = await requireStoreOrRedirect(handle, { content: ["write"] });
  const definition = await getMetaobjectDefinition(store.id, definitionId);
  if (!definition) notFound();
  return (
    <MetaobjectEntryForm
      handle={handle}
      definition={{ id: definition.id, name: definition.name, type: definition.type, fields: definition.fields }}
      entryId={null}
      canWrite
      initial={{ handle: "", publishStatus: "ACTIVE", fields: {} }}
    />
  );
});
