import type { Metadata } from "next";
import { redirectOrNotFound } from "@/server/storefront/redirects";
import { resolveStorefront } from "@/server/storefront/context";
import { getStorefrontBlog } from "@/server/storefront/queries";
import { RenderTemplate } from "@/storefront/render";
import { suspended } from "@/components/suspended";

const str = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

export async function generateMetadata({ params }: PageProps<"/sf/[mode]/[key]/blogs/[blog]">): Promise<Metadata> {
  const { blog: handle } = await params;
  const sf = await resolveStorefront(params);
  const data = await getStorefrontBlog(sf.store.id, handle);
  if (!data) return { title: "Blog not found" };
  return { title: data.blog.seoTitle ?? data.blog.title, description: data.blog.seoDescription ?? undefined };
}

export default suspended(async function BlogPage({ params, searchParams }: PageProps<"/sf/[mode]/[key]/blogs/[blog]">) {
  const { blog: handle } = await params;
  const sp = await searchParams;
  const sf = await resolveStorefront(params);
  const page = Math.max(1, Math.floor(Number(str(sp.page) ?? 1)) || 1);
  const tag = str(sp.tag)?.slice(0, 64) ?? null;
  const data = await getStorefrontBlog(sf.store.id, handle, { page, tag });
  if (!data) return redirectOrNotFound(sf.store.id, sf.base, `/blogs/${handle}`);
  return <RenderTemplate kind="BLOG" sf={sf} page={{ blog: { ...data, tag } }} />;
}, null);
