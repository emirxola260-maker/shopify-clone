import Link from "next/link";
import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { listRedirects } from "@/server/modules/content";
import { AdminPage, Card } from "@/components/admin/page";
import { suspended } from "@/components/suspended";
import { RedirectsTable } from "./redirects-table";

export const metadata = { title: "URL redirects" };

const str = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

export default suspended(async function RedirectsPage({ params, searchParams }: PageProps<"/store/[handle]/online-store/redirects">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { content: ["read"] });
  const page = Math.max(1, Math.floor(Number(str(sp.page) ?? 1)) || 1);
  const q = str(sp.q)?.slice(0, 100) ?? "";
  const [redirects, canWrite] = await Promise.all([
    listRedirects(store.id, { q, page }),
    requireStore(handle, { content: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  const base = `/store/${handle}/online-store/redirects`;

  return (
    <AdminPage title="URL redirects" subtitle="Send old addresses somewhere that still exists.">
      <Card padded={false} className="mb-4">
        <form className="px-4 py-2" action={base}>
          <input
            name="q"
            defaultValue={q}
            placeholder="Search redirects"
            aria-label="Search redirects"
            className="h-8 w-full max-w-xs rounded-lg border border-input bg-transparent px-2.5 text-[13px] outline-none focus-visible:border-ring"
          />
        </form>
      </Card>
      <RedirectsTable
        handle={handle}
        canWrite={canWrite}
        filtered={Boolean(q)}
        rows={redirects.rows.map((r) => ({ id: r.id, path: r.path, target: r.target }))}
      />
      {redirects.total > redirects.pageSize && (
        <div className="flex items-center justify-between gap-2 text-xs text-[var(--p-text-subdued)]">
          <span>
            {(redirects.page - 1) * redirects.pageSize + 1}–{Math.min(redirects.page * redirects.pageSize, redirects.total)} of {redirects.total}
          </span>
          <span className="flex gap-2">
            {redirects.page > 1 && (
              <Link href={`${base}?page=${redirects.page - 1}${q ? `&q=${encodeURIComponent(q)}` : ""}`} className="text-[var(--p-link)] hover:underline">
                Previous
              </Link>
            )}
            {redirects.page * redirects.pageSize < redirects.total && (
              <Link href={`${base}?page=${redirects.page + 1}${q ? `&q=${encodeURIComponent(q)}` : ""}`} className="text-[var(--p-link)] hover:underline">
                Next
              </Link>
            )}
          </span>
        </div>
      )}
    </AdminPage>
  );
});
