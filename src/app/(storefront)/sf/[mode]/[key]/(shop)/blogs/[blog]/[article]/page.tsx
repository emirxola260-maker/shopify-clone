import type { Metadata } from "next";
import { redirectOrNotFound } from "@/server/storefront/redirects";
import { resolveStorefront } from "@/server/storefront/context";
import { getStorefrontArticle } from "@/server/storefront/queries";
import { RenderTemplate } from "@/storefront/render";
import { suspended } from "@/components/suspended";

export async function generateMetadata({ params }: PageProps<"/sf/[mode]/[key]/blogs/[blog]/[article]">): Promise<Metadata> {
  const { blog, article: handle } = await params;
  const sf = await resolveStorefront(params);
  const data = await getStorefrontArticle(sf.store.id, blog, handle);
  if (!data) return { title: "Blog post not found" };
  const { article } = data;
  return {
    title: article.seoTitle ?? article.title,
    description: article.seoDescription ?? article.summary ?? undefined,
    openGraph: article.image?.url ? { images: [article.image.url] } : undefined,
  };
}

export default suspended(async function ArticlePage({ params }: PageProps<"/sf/[mode]/[key]/blogs/[blog]/[article]">) {
  const { blog, article: handle } = await params;
  const sf = await resolveStorefront(params);
  const data = await getStorefrontArticle(sf.store.id, blog, handle);
  if (!data) return redirectOrNotFound(sf.store.id, sf.base, `/blogs/${blog}/${handle}`);
  const { article, more } = data;
  return (
    <RenderTemplate
      kind="ARTICLE"
      sf={sf}
      page={{
        article: {
          article: {
            title: article.title,
            handle: article.handle,
            body: article.body,
            summary: article.summary,
            authorName: article.authorName,
            publishedAt: article.publishedAt,
            tags: article.tags,
            imageUrl: article.image?.url ?? null,
            imageAlt: article.image?.alt ?? null,
            blog: article.blog,
          },
          more,
        },
      }}
    />
  );
}, null);
