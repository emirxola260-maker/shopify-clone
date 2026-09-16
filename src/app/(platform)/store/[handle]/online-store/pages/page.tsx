import Link from "next/link";
import { FileText } from "lucide-react";
import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { listPages } from "@/server/modules/content";
import { storefrontUrl } from "@/lib/hosts";
import { shortDateLabel } from "@/lib/dates";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Pages" };

const str = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

export default suspended(async function PagesIndex({ params, searchParams }: PageProps<"/store/[handle]/online-store/pages">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { content: ["read"] });
  const page = Math.max(1, Math.floor(Number(str(sp.page) ?? 1)) || 1);
  const q = str(sp.q)?.slice(0, 100) ?? "";
  const [pages, canWrite] = await Promise.all([
    listPages(store.id, { q, page }),
    requireStore(handle, { content: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  const base = `/store/${handle}/online-store/pages`;
  const addButton = (
    <Button asChild>
      <Link href={`${base}/new`}>Add page</Link>
    </Button>
  );

  return (
    <AdminPage title="Pages" subtitle="About, contact, FAQ — the pages of your store that aren't products." actions={canWrite && pages.total > 0 ? addButton : undefined}>
      {pages.total === 0 && !q ? (
        <Card padded={false}>
          <EmptyState
            heading="No pages yet"
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <FileText className="size-6 text-[var(--p-text-subdued)]" />
              </span>
            }
            action={canWrite ? addButton : undefined}
          >
            Write about your store, how to reach you, or anything else customers ask about. Pages can be linked from your navigation.
          </EmptyState>
        </Card>
      ) : (
        <Card padded={false}>
          <form className="border-b border-[var(--p-border)] px-4 py-2" action={base}>
            <input
              name="q"
              defaultValue={q}
              placeholder="Search pages"
              aria-label="Search pages"
              className="h-8 w-full max-w-xs rounded-lg border border-input bg-transparent px-2.5 text-[13px] outline-none focus-visible:border-ring"
            />
          </form>
          {pages.rows.length === 0 ? (
            <p className="px-4 py-6 text-center text-[13px] text-[var(--p-text-subdued)]">No pages match “{q}”.</p>
          ) : (
            <table className="w-full text-[13px]" aria-label="Pages">
              <thead className="text-left text-xs text-[var(--p-text-subdued)]">
                <tr>
                  <th className="px-4 py-2 font-medium">Title</th>
                  <th className="px-4 py-2 font-medium">Visibility</th>
                  <th className="px-4 py-2 font-medium">Last updated</th>
                </tr>
              </thead>
              <tbody>
                {pages.rows.map((row) => (
                  <tr key={row.id} className="border-t border-[var(--p-border)]">
                    <td className="px-4 py-2">
                      <Link href={`${base}/${row.id}`} className="font-medium hover:underline">
                        {row.title}
                      </Link>
                      <span className="block text-xs text-[var(--p-text-subdued)]">
                        {storefrontUrl(handle).replace(/^https?:\/\//, "")}/pages/{row.handle}
                      </span>
                    </td>
                    <td className="px-4 py-2">{row.isPublished ? <StatusBadge tone="success">Visible</StatusBadge> : <StatusBadge>Hidden</StatusBadge>}</td>
                    <td className="px-4 py-2 whitespace-nowrap text-[var(--p-text-subdued)]">{shortDateLabel(row.updatedAt, store.ianaTimezone)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {pages.total > pages.pageSize && (
            <div className="flex items-center justify-between gap-2 border-t border-[var(--p-border)] px-4 py-2 text-xs text-[var(--p-text-subdued)]">
              <span>
                {(pages.page - 1) * pages.pageSize + 1}–{Math.min(pages.page * pages.pageSize, pages.total)} of {pages.total}
              </span>
              <span className="flex gap-2">
                {pages.page > 1 && (
                  <Link href={`${base}?page=${pages.page - 1}${q ? `&q=${encodeURIComponent(q)}` : ""}`} className="text-[var(--p-link)] hover:underline">
                    Previous
                  </Link>
                )}
                {pages.page * pages.pageSize < pages.total && (
                  <Link href={`${base}?page=${pages.page + 1}${q ? `&q=${encodeURIComponent(q)}` : ""}`} className="text-[var(--p-link)] hover:underline">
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
