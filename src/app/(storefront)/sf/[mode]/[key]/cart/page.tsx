import { resolveStorefront } from "@/server/storefront/context";
import { RenderTemplate } from "@/storefront/render";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Your cart" };

export default suspended(async function CartRoute({ params }: PageProps<"/sf/[mode]/[key]/cart">) {
  const sf = await resolveStorefront(params);
  return <RenderTemplate kind="CART" sf={sf} />;
}, null);
