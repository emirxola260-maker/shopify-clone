import Link from "next/link";
import { settingValue, type SectionSchema } from "@/storefront/theme/types";
import type { StorefrontArticleCard } from "@/server/storefront/queries";
import type { SectionDefinition, SectionProps } from "./types";

/**
 * Blog sections: the list of posts of one blog, and one post. Both read what the route loaded into
 * ctx.page.blog / ctx.page.article, so a merchant can reorder or hide them in the theme editor
 * like any other section.
 */

const dateLabel = (date: Date | null) => (date ? new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(date) : null);

function ArticleCard({ base, blogHandle, article, showImage }: { base: string; blogHandle: string; article: StorefrontArticleCard; showImage: boolean }) {
  const href = `${base}/blogs/${blogHandle}/${article.handle}`;
  return (
    <article className="group">
      {showImage && (
        <Link href={href} className="block overflow-hidden rounded-[var(--sf-radius)] bg-[var(--sf-muted)]">
          {article.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={article.imageUrl} alt={article.imageAlt ?? ""} className="aspect-[3/2] w-full object-cover transition group-hover:scale-[1.02]" />
          ) : (
            <span className="block aspect-[3/2] w-full" />
          )}
        </Link>
      )}
      <p className="mt-3 text-xs uppercase tracking-[0.2em] opacity-60">
        {[dateLabel(article.publishedAt), article.authorName].filter(Boolean).join(" · ")}
      </p>
      <h3 className="sf-heading mt-1 text-xl">
        <Link href={href} className="hover:underline underline-offset-4">
          {article.title}
        </Link>
      </h3>
      {article.summary && <p className="mt-2 text-sm opacity-75">{article.summary}</p>}
    </article>
  );
}

const blogSchema: SectionSchema = {
  type: "main-blog",
  name: "Blog posts",
  enabledOn: ["BLOG"],
  settings: [
    { id: "show_heading", type: "checkbox", label: "Show the blog title", default: true },
    { id: "columns", type: "range", label: "Columns on desktop", min: 1, max: 4, step: 1, default: 3 },
    { id: "show_images", type: "checkbox", label: "Show featured images", default: true },
  ],
};

function MainBlog({ section, ctx }: SectionProps) {
  const data = ctx.page.blog;
  if (!data) return null;
  const columns = Number(settingValue(blogSchema.settings, section.settings, "columns"));
  const showImages = settingValue<boolean>(blogSchema.settings, section.settings, "show_images") !== false;
  const showHeading = settingValue<boolean>(blogSchema.settings, section.settings, "show_heading") !== false;
  const pages = Math.ceil(data.total / data.pageSize);
  const pageHref = (page: number) => `${ctx.sf.base}/blogs/${data.blog.handle}${page > 1 ? `?page=${page}` : ""}${data.tag ? `${page > 1 ? "&" : "?"}tag=${encodeURIComponent(data.tag)}` : ""}`;

  return (
    <div className="mx-auto max-w-[var(--sf-page-width)] px-5 py-12">
      {showHeading && <h1 className="sf-heading text-center text-[calc(2.5rem*var(--sf-heading-scale))]">{data.blog.title}</h1>}
      {data.tag && (
        <p className="mt-3 text-center text-sm opacity-70">
          Tagged “{data.tag}” ·{" "}
          <Link href={`${ctx.sf.base}/blogs/${data.blog.handle}`} className="underline underline-offset-4">
            Show all
          </Link>
        </p>
      )}
      {data.articles.length === 0 ? (
        <p className="mt-10 text-center opacity-70">No posts yet.</p>
      ) : (
        <div className="mt-10 grid gap-10 sm:grid-cols-2" style={{ gridTemplateColumns: `repeat(var(--sf-blog-columns, ${columns}), minmax(0, 1fr))` }}>
          {data.articles.map((a) => (
            <ArticleCard key={a.handle} base={ctx.sf.base} blogHandle={data.blog.handle} article={a} showImage={showImages} />
          ))}
        </div>
      )}
      {pages > 1 && (
        <nav className="mt-12 flex justify-center gap-3 text-sm" aria-label="Pagination">
          {data.page > 1 && (
            <Link href={pageHref(data.page - 1)} className="underline underline-offset-4">
              Previous
            </Link>
          )}
          <span className="opacity-60">
            Page {data.page} of {pages}
          </span>
          {data.page < pages && (
            <Link href={pageHref(data.page + 1)} className="underline underline-offset-4">
              Next
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}

const articleSchema: SectionSchema = {
  type: "main-article",
  name: "Blog post",
  enabledOn: ["ARTICLE"],
  settings: [
    { id: "show_image", type: "checkbox", label: "Show the featured image", default: true },
    { id: "show_author", type: "checkbox", label: "Show the author", default: true },
    { id: "show_more", type: "checkbox", label: "Show more posts at the end", default: true },
  ],
};

function MainArticle({ section, ctx }: SectionProps) {
  const data = ctx.page.article;
  if (!data) return null;
  const { article } = data;
  const showImage = settingValue<boolean>(articleSchema.settings, section.settings, "show_image") !== false;
  const showAuthor = settingValue<boolean>(articleSchema.settings, section.settings, "show_author") !== false;
  const showMore = settingValue<boolean>(articleSchema.settings, section.settings, "show_more") !== false;

  return (
    <div className="mx-auto max-w-[var(--sf-page-width)] px-5 py-12">
      <article className="mx-auto max-w-3xl">
        <p className="text-xs uppercase tracking-[0.2em] opacity-60">
          <Link href={`${ctx.sf.base}/blogs/${article.blog.handle}`} className="hover:underline underline-offset-4">
            {article.blog.title}
          </Link>
          {article.publishedAt ? ` · ${dateLabel(article.publishedAt)}` : ""}
          {showAuthor ? ` · ${article.authorName}` : ""}
        </p>
        <h1 className="sf-heading mt-3 text-[calc(2.5rem*var(--sf-heading-scale))] leading-tight">{article.title}</h1>
        {showImage && article.imageUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={article.imageUrl} alt={article.imageAlt ?? ""} className="mt-8 w-full rounded-[var(--sf-radius)] object-cover" />
        )}
        <div className="sf-rte mt-8" dangerouslySetInnerHTML={{ __html: article.body }} />
        {article.tags.length > 0 && (
          <ul className="mt-8 flex flex-wrap gap-2 text-xs">
            {article.tags.map((tag) => (
              <li key={tag}>
                <Link href={`${ctx.sf.base}/blogs/${article.blog.handle}?tag=${encodeURIComponent(tag)}`} className="rounded-full bg-[var(--sf-muted)] px-3 py-1 hover:underline">
                  {tag}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </article>

      {showMore && data.more.length > 0 && (
        <section className="mt-16 border-t border-[color-mix(in_srgb,var(--sf-text)_12%,transparent)] pt-10">
          <h2 className="sf-heading text-center text-2xl">More from {article.blog.title}</h2>
          <div className="mt-8 grid gap-10 sm:grid-cols-2 lg:grid-cols-3">
            {data.more.map((a) => (
              <ArticleCard key={a.handle} base={ctx.sf.base} blogHandle={article.blog.handle} article={a} showImage />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

export const contentSections: Record<string, SectionDefinition> = {
  "main-blog": { schema: blogSchema, Component: MainBlog },
  "main-article": { schema: articleSchema, Component: MainArticle },
};
