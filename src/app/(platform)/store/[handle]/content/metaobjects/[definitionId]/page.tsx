import Link from "next/link";
import { notFound } from "next/navigation";
import { Boxes } from "lucide-react";
import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { getMetaobjectDefinition, listMetaobjects } from "@/server/modules/metaobjects";
import { displayValue } from "@/lib/metafields/display";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { shortDateLabel } from "@/lib/dates";

export const metadata = { title: "Metaobject entries" };

export default suspended(async function MetaobjectEntriesPage({ params, searchParams }: PageProps<"/store/[handle]/content/metaobjects/[definitionId]">) {
  const { handle, definitionId } = await params;
  const sp = await searchParams;
  if (definitionId.length > 64) notFound();
  const { store } = await requireStoreOrRedirect(handle, { content: ["read"] });
  const definition = await getMetaobjectDefinition(store.id, definitionId);
  if (!definition) notFound();
  const page = Math.max(1, Math.floor(Number(typeof sp.page === "string" ? sp.page : 1)) || 1);
  const [entries, canWrite] = await Promise.all([
    listMetaobjects(store.id, definition.id, { page }),
    requireStore(handle, { content: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  const base = `/store/${handle}/content/metaobjects/${definition.id}`;
  const columns = definition.fields.slice(0, 3);
  const addButton = (
    <Button asChild>
      <Link href={`${base}/new`}>Add entry</Link>
    </Button>
  );

  return (
    <AdminPage title={definition.name} subtitle={definition.description ?? definition.type} backHref={`/store/${handle}/content/metaobjects`} actions={canWrite && entries.total > 0 ? addButton : undefined}>
      {entries.total === 0 ? (
        <Card padded={false}>
          <EmptyState
            heading={`No ${definition.name.toLowerCase()} entries yet`}
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <Boxes className="size-6 text-[var(--p-text-subdued)]" />
              </span>
            }
            action={canWrite ? addButton : undefined}
          >
            Each entry fills in the fields of this definition and can be linked from a product, a page or your theme.
          </EmptyState>
        </Card>
      ) : (
        <Card padded={false}>
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]" aria-label={`${definition.name} entries`}>
              <thead className="text-left text-xs text-[var(--p-text-subdued)]">
                <tr>
                  <th className="px-4 py-2 font-medium">Name</th>
                  {columns.map((c) => (
                    <th key={c.key} className="px-4 py-2 font-medium">
                      {c.name}
                    </th>
                  ))}
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 font-medium">Updated</th>
                </tr>
              </thead>
              <tbody>
                {entries.rows.map((entry) => (
                  <tr key={entry.id} className="border-t border-[var(--p-border)]">
                    <td className="px-4 py-2">
                      <Link href={`${base}/${entry.id}`} className="font-medium hover:underline">
                        {entry.displayName}
                      </Link>
                      <span className="block font-mono text-xs text-[var(--p-text-subdued)]">{entry.handle}</span>
                    </td>
                    {columns.map((c) => (
                      <td key={c.key} className="max-w-[240px] truncate px-4 py-2">
                        {entry.fields[c.key] ? displayValue(c.type, entry.fields[c.key]) : "—"}
                      </td>
                    ))}
                    <td className="px-4 py-2">{entry.publishStatus === "ACTIVE" ? <StatusBadge tone="success">Visible</StatusBadge> : <StatusBadge>Draft</StatusBadge>}</td>
                    <td className="px-4 py-2 whitespace-nowrap text-[var(--p-text-subdued)]">{shortDateLabel(entry.updatedAt, store.ianaTimezone)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {entries.total > entries.pageSize && (
            <div className="flex items-center justify-between gap-2 border-t border-[var(--p-border)] px-4 py-2 text-xs text-[var(--p-text-subdued)]">
              <span>
                {(entries.page - 1) * entries.pageSize + 1}–{Math.min(entries.page * entries.pageSize, entries.total)} of {entries.total}
              </span>
              <span className="flex gap-2">
                {entries.page > 1 && (
                  <Link href={`${base}?page=${entries.page - 1}`} className="text-[var(--p-link)] hover:underline">
                    Previous
                  </Link>
                )}
                {entries.page * entries.pageSize < entries.total && (
                  <Link href={`${base}?page=${entries.page + 1}`} className="text-[var(--p-link)] hover:underline">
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
