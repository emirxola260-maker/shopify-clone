import { resolveStorefront } from "@/server/storefront/context";
import { RenderTemplate } from "@/storefront/render";
import { suspended } from "@/components/suspended";

export default suspended(async function StorefrontHome({ params }: PageProps<"/sf/[mode]/[key]">) {
  const sf = await resolveStorefront(params);
  return <RenderTemplate kind="INDEX" sf={sf} />;
}, null);
