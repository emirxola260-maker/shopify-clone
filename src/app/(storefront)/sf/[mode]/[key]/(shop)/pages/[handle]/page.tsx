import type { Metadata } from "next";
import { redirectOrNotFound } from "@/server/storefront/redirects";
import { resolveStorefront } from "@/server/storefront/context";
import { getStorefrontPage } from "@/server/storefront/queries";
import { RenderTemplate } from "@/storefront/render";
import { suspended } from "@/components/suspended";

export async function generateMetadata({ params }: PageProps<"/sf/[mode]/[key]/pages/[handle]">): Promise<Metadata> {
  const { handle } = await params;
  const sf = await resolveStorefront(params);
  const page = await getStorefrontPage(sf.store.id, handle);
  if (!page) return { title: "Page not found" };
  return { title: page.seoTitle ?? page.title, description: page.seoDescription ?? undefined };
}

export default suspended(async function StorefrontPage({ params }: PageProps<"/sf/[mode]/[key]/pages/[handle]">) {
  const { handle } = await params;
  const sf = await resolveStorefront(params);
  const page = await getStorefrontPage(sf.store.id, handle);
  if (!page) return redirectOrNotFound(sf.store.id, sf.base, `/pages/${handle}`);
  return <RenderTemplate kind="PAGE" sf={sf} page={{ html: { title: page.title, body: page.body } }} />;
}, null);
