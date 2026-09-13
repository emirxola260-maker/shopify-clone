import { resolveStorefront } from "@/server/storefront/context";
import { RenderTemplate } from "@/storefront/render";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Collections" };

export default suspended(async function CollectionsPage({ params }: PageProps<"/sf/[mode]/[key]/collections">) {
  const sf = await resolveStorefront(params);
  return <RenderTemplate kind="LIST_COLLECTIONS" sf={sf} />;
}, null);
