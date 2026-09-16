import { notFound } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { ownerBySlug } from "@/lib/metafields/owners";
import { DEFAULT_NAMESPACE } from "@/lib/metafields/identifiers";
import { suspended } from "@/components/suspended";
import { DefinitionForm } from "../definition-form";

export const metadata = { title: "Add definition" };

export default suspended(async function NewDefinitionPage({ params }: PageProps<"/store/[handle]/settings/custom-data/[owner]/new">) {
  const { handle, owner: slug } = await params;
  const owner = ownerBySlug(slug);
  if (!owner || !owner.available) notFound();
  await requireStoreOrRedirect(handle, { settings: ["write"] });
  return (
    <DefinitionForm
      handle={handle}
      ownerSlug={owner.slug}
      ownerLabel={owner.label}
      definitionId={null}
      valueCount={0}
      canWrite
      initial={{ name: "", namespace: DEFAULT_NAMESPACE, key: "", description: "", base: "single_line_text_field", list: false, storefrontAccess: true, pinned: false, validations: [] }}
    />
  );
});
