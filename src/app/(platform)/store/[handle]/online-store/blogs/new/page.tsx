import { redirect } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { articleTagSuggestions, listBlogs } from "@/server/modules/content";
import { storefrontUrl } from "@/lib/hosts";
import { suspended } from "@/components/suspended";
import { ArticleForm } from "../article-form";

export const metadata = { title: "Add blog post" };

export default suspended(async function NewArticlePage({ params, searchParams }: PageProps<"/store/[handle]/online-store/blogs/new">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store, session } = await requireStoreOrRedirect(handle, { content: ["write"] });
  const [blogs, tags] = await Promise.all([listBlogs(store.id), articleTagSuggestions(store.id)]);
  // a post has to live in a blog; send the merchant to create one first
  if (blogs.length === 0) redirect(`/store/${handle}/online-store/blogs/manage?new=1`);
  const wanted = typeof sp.blog === "string" ? sp.blog : "";
  return (
    <ArticleForm
      handle={handle}
      articleId={null}
      canWrite
      blogs={blogs.map((b) => ({ id: b.id, title: b.title, handle: b.handle }))}
      tagSuggestions={tags}
      initialImageUrl={null}
      storefrontBase={storefrontUrl(handle).replace(/\/$/, "")}
      initial={{
        blogId: blogs.find((b) => b.id === wanted)?.id ?? blogs[0].id,
        title: "",
        handle: "",
        body: "",
        summary: "",
        authorName: session.user.name || "",
        imageFileId: null,
        isPublished: true,
        tags: [],
        seoTitle: "",
        seoDescription: "",
      }}
    />
  );
});
