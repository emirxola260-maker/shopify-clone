import { resolveStorefront } from "@/server/storefront/context";
import { RenderTemplate } from "@/storefront/render";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Search" };

export default suspended(async function SearchPage({ params, searchParams }: PageProps<"/sf/[mode]/[key]/search">) {
  const sp = await searchParams;
  const sf = await resolveStorefront(params);
  const q = typeof sp.q === "string" ? sp.q.slice(0, 200) : "";
  const page = Math.max(1, Number(typeof sp.page === "string" ? sp.page : 1) || 1);
  return <RenderTemplate kind="SEARCH" sf={sf} page={{ search: { q, page } }} />;
}, null);
