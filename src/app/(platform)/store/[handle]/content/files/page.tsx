import { requireStoreOrRedirect } from "@/server/session";
import { listFiles } from "@/server/modules/files";
import { AdminPage } from "@/components/admin/page";
import { suspended } from "@/components/suspended";
import { FilesTable } from "./files-table";

export const metadata = { title: "Files" };

export default suspended(async function FilesPage({ params, searchParams }: PageProps<"/store/[handle]/content/files">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { content: ["read"] });
  const q = typeof sp.q === "string" ? sp.q : undefined;
  const page = Math.max(1, Number(typeof sp.page === "string" ? sp.page : 1) || 1);
  const result = await listFiles(store.id, { q, page });
  return (
    <AdminPage title="Files">
      <FilesTable handle={handle} rows={result.rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }))} total={result.total} page={page} pageSize={result.pageSize} q={q ?? ""} />
    </AdminPage>
  );
});
