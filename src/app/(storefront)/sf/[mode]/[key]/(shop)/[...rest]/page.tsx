import { resolveStorefront } from "@/server/storefront/context";
import { redirectOrNotFound } from "@/server/storefront/redirects";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Page not found", robots: { index: false } };

/**
 * Any storefront path nothing else handles: an old URL the merchant redirected goes to its new
 * home, anything else shows the theme's 404 page.
 */
export default suspended(async function StorefrontCatchAll({ params }: PageProps<"/sf/[mode]/[key]/[...rest]">) {
  const { rest } = await params;
  const sf = await resolveStorefront(params);
  return redirectOrNotFound(sf.store.id, sf.base, `/${rest.map((s) => decodeURIComponent(s)).join("/")}`);
}, null);
