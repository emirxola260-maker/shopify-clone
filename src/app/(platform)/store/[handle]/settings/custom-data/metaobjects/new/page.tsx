import { requireStoreOrRedirect } from "@/server/session";
import { suspended } from "@/components/suspended";
import { MetaobjectDefinitionForm } from "../definition-form";

export const metadata = { title: "Add metaobject definition" };

export default suspended(async function NewMetaobjectDefinitionPage({ params }: PageProps<"/store/[handle]/settings/custom-data/metaobjects/new">) {
  const { handle } = await params;
  await requireStoreOrRedirect(handle, { settings: ["write"] });
  return (
    <MetaobjectDefinitionForm
      handle={handle}
      definitionId={null}
      entryCount={0}
      canWrite
      initial={{ type: "", name: "", description: "", displayNameKey: "", fields: [{ key: "", name: "", description: "", type: "single_line_text_field", required: true }] }}
    />
  );
});
