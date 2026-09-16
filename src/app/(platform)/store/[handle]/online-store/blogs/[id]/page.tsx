import { notFound } from "next/navigation";
import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { articleTagSuggestions, getArticle, listBlogs } from "@/server/modules/content";
import { storefrontUrl } from "@/lib/hosts";
import { suspended } from "@/components/suspended";
import { ArticleForm } from "../article-form";

export const metadata = { title: "Blog post" };

export default suspended(async function EditArticlePage({ params }: PageProps<"/store/[handle]/online-store/blogs/[id]">) {
  const { handle, id } = await params;
  if (id.length > 64) notFound();
  const { store } = await requireStoreOrRedirect(handle, { content: ["read"] });
  const [article, blogs, tags, canWrite] = await Promise.all([
    getArticle(store.id, id),
    listBlogs(store.id),
    articleTagSuggestions(store.id),
    requireStore(handle, { content: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  if (!article) notFound();
  return (
    <ArticleForm
      key={article.updatedAt.toISOString()}
      handle={handle}
      articleId={article.id}
      canWrite={canWrite}
      blogs={blogs.map((b) => ({ id: b.id, title: b.title, handle: b.handle }))}
      tagSuggestions={tags}
      initialImageUrl={article.image?.url ?? null}
      storefrontBase={storefrontUrl(handle).replace(/\/$/, "")}
      initial={{
        blogId: article.blogId,
        title: article.title,
        handle: article.handle,
        body: article.body,
        summary: article.summary ?? "",
        authorName: article.authorName,
        imageFileId: article.imageFileId,
        isPublished: article.isPublished,
        tags: article.tags,
        seoTitle: article.seoTitle ?? "",
        seoDescription: article.seoDescription ?? "",
      }}
    />
  );
});
