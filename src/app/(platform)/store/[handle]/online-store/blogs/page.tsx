import Link from "next/link";
import { NotebookPen } from "lucide-react";
import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { listArticles, listBlogs } from "@/server/modules/content";
import { storefrontUrl } from "@/lib/hosts";
import { shortDateLabel } from "@/lib/dates";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Blog posts" };

const str = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
const STATUSES = [
  { value: "all", label: "All posts" },
  { value: "published", label: "Visible" },
  { value: "draft", label: "Hidden" },
] as const;

export default suspended(async function BlogPostsIndex({ params, searchParams }: PageProps<"/store/[handle]/online-store/blogs">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { content: ["read"] });
  const page = Math.max(1, Math.floor(Number(str(sp.page) ?? 1)) || 1);
  const q = str(sp.q)?.slice(0, 100) ?? "";
  const status = STATUSES.find((s) => s.value === str(sp.status))?.value ?? "all";
  const blogFilter = str(sp.blog)?.slice(0, 64) ?? "";
  const [blogs, canWrite] = await Promise.all([
    listBlogs(store.id),
    requireStore(handle, { content: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  const blogId = blogs.some((b) => b.id === blogFilter) ? blogFilter : "";
  const articles = await listArticles(store.id, { q, page, status, ...(blogId ? { blogId } : {}) });
  const base = `/store/${handle}/online-store/blogs`;
  const host = storefrontUrl(handle).replace(/^https?:\/\//, "");
  const filtered = Boolean(q || blogId || status !== "all");
  const query = (over: Record<string, string | number>) => {
    const next = new URLSearchParams();
    for (const [k, v] of Object.entries({ q, blog: blogId, status: status === "all" ? "" : status, page: "", ...over })) if (v) next.set(k, String(v));
    const s = next.toString();
    return s ? `${base}?${s}` : base;
  };
  const addButton = (
    <Button asChild>
      <Link href={blogs.length === 0 ? `${base}/manage` : `${base}/new`}>Add blog post</Link>
    </Button>
  );

  return (
    <AdminPage
      title="Blog posts"
      subtitle="Write about what's new, then link the blog from your navigation."
      actions={
        <>
          <Button asChild variant="outline">
            <Link href={`${base}/manage`}>Manage blogs</Link>
          </Button>
          {canWrite && (articles.total > 0 || filtered) ? addButton : null}
        </>
      }
    >
      {articles.total === 0 && !filtered ? (
        <Card padded={false}>
          <EmptyState
            heading={blogs.length === 0 ? "Create a blog to start writing" : "No blog posts yet"}
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <NotebookPen className="size-6 text-[var(--p-text-subdued)]" />
              </span>
            }
            action={canWrite ? addButton : undefined}
          >
            {blogs.length === 0
              ? "Posts live in a blog — one for company news, another for guides, as many as you like."
              : "Share news, how-tos and stories. Posts you keep hidden stay off your storefront until you publish them."}
          </EmptyState>
        </Card>
      ) : (
        <Card padded={false}>
          <form className="flex flex-wrap items-center gap-2 border-b border-[var(--p-border)] px-4 py-2" action={base}>
            <input
              name="q"
              defaultValue={q}
              placeholder="Search posts"
              aria-label="Search posts"
              className="h-8 w-full max-w-xs rounded-lg border border-input bg-transparent px-2.5 text-[13px] outline-none focus-visible:border-ring"
            />
            {blogs.length > 1 && (
              <select name="blog" defaultValue={blogId} aria-label="Blog" className="h-8 rounded-lg border border-input bg-transparent px-2 text-[13px]">
                <option value="">All blogs</option>
                {blogs.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.title}
                  </option>
                ))}
              </select>
            )}
            <select name="status" defaultValue={status} aria-label="Visibility" className="h-8 rounded-lg border border-input bg-transparent px-2 text-[13px]">
              {STATUSES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
            <Button type="submit" variant="outline" size="sm">
              Filter
            </Button>
            {filtered && (
              <Link href={base} className="text-[13px] text-[var(--p-link)] hover:underline">
                Clear
              </Link>
            )}
          </form>
          {articles.rows.length === 0 ? (
            <p className="px-4 py-6 text-center text-[13px] text-[var(--p-text-subdued)]">No blog posts match these filters.</p>
          ) : (
            <table className="w-full text-[13px]" aria-label="Blog posts">
              <thead className="text-left text-xs text-[var(--p-text-subdued)]">
                <tr>
                  <th className="px-4 py-2 font-medium">Title</th>
                  <th className="px-4 py-2 font-medium">Blog</th>
                  <th className="px-4 py-2 font-medium">Author</th>
                  <th className="px-4 py-2 font-medium">Visibility</th>
                  <th className="px-4 py-2 font-medium">Date</th>
                </tr>
              </thead>
              <tbody>
                {articles.rows.map((row) => (
                  <tr key={row.id} className="border-t border-[var(--p-border)]">
                    <td className="px-4 py-2">
                      <Link href={`${base}/${row.id}`} className="font-medium hover:underline">
                        {row.title}
                      </Link>
                      <span className="block text-xs text-[var(--p-text-subdued)]">
                        {host}/blogs/{row.blog.handle}/{row.handle}
                      </span>
                    </td>
                    <td className="px-4 py-2">{row.blog.title}</td>
                    <td className="px-4 py-2">{row.authorName}</td>
                    <td className="px-4 py-2">{row.isPublished ? <StatusBadge tone="success">Visible</StatusBadge> : <StatusBadge>Hidden</StatusBadge>}</td>
                    <td className="px-4 py-2 whitespace-nowrap text-[var(--p-text-subdued)]">{shortDateLabel(row.publishedAt ?? row.updatedAt, store.ianaTimezone)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {articles.total > articles.pageSize && (
            <div className="flex items-center justify-between gap-2 border-t border-[var(--p-border)] px-4 py-2 text-xs text-[var(--p-text-subdued)]">
              <span>
                {(articles.page - 1) * articles.pageSize + 1}–{Math.min(articles.page * articles.pageSize, articles.total)} of {articles.total}
              </span>
              <span className="flex gap-2">
                {articles.page > 1 && (
                  <Link href={query({ page: articles.page - 1 })} className="text-[var(--p-link)] hover:underline">
                    Previous
                  </Link>
                )}
                {articles.page * articles.pageSize < articles.total && (
                  <Link href={query({ page: articles.page + 1 })} className="text-[var(--p-link)] hover:underline">
                    Next
                  </Link>
                )}
              </span>
            </div>
          )}
        </Card>
      )}
    </AdminPage>
  );
});
