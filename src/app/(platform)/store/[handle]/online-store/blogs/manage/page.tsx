import Link from "next/link";
import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { getBlog, listBlogs } from "@/server/modules/content";
import { storefrontUrl } from "@/lib/hosts";
import { AdminPage } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { BlogsManager, type BlogRow } from "./blogs-manager";

export const metadata = { title: "Blogs" };

export default suspended(async function ManageBlogsPage({ params, searchParams }: PageProps<"/store/[handle]/online-store/blogs/manage">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { content: ["read"] });
  const [blogs, canWrite] = await Promise.all([
    listBlogs(store.id),
    requireStore(handle, { content: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  // the SEO fields aren't in the list query; fetch them for the edit dialog
  const rows: BlogRow[] = await Promise.all(
    blogs.map(async (b) => {
      const full = await getBlog(store.id, b.id);
      return { id: b.id, title: b.title, handle: b.handle, commentPolicy: b.commentPolicy, articles: b.articles, seoTitle: full?.seoTitle ?? "", seoDescription: full?.seoDescription ?? "" };
    }),
  );
  const base = `/store/${handle}/online-store/blogs`;

  return (
    <AdminPage
      title="Blogs"
      backHref={base}
      subtitle="Every post belongs to a blog. Each blog gets its own address and comment setting."
      actions={
        <Button asChild variant="outline">
          <Link href={base}>All posts</Link>
        </Button>
      }
    >
      <BlogsManager handle={handle} blogs={rows} canWrite={canWrite} openNew={sp.new === "1"} storefrontBase={storefrontUrl(handle).replace(/\/$/, "")} />
    </AdminPage>
  );
});
