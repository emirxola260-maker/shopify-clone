import Link from "next/link";
import { FileText } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { listDraftOrders, type DraftListQuery } from "@/server/modules/draft-orders";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { DraftsIndex } from "./drafts-index";
import { formatDraftDate } from "./format";

export const metadata = { title: "Drafts" };

const TABS = ["open", "invoice_sent", "completed"] as const;

export default suspended(async function DraftsPage({ params, searchParams }: PageProps<"/store/[handle]/orders/drafts">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { orders: ["read"] });
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const tab = TABS.find((t) => t === str("status"));
  const query: DraftListQuery = { tab: tab ?? "all", q: str("q"), page: Number(str("page") ?? 1) || 1 };
  const result = await listDraftOrders(store.id, query);
  const createButton = (
    <Button asChild>
      <Link href={`/store/${handle}/orders/drafts/new`}>Create order</Link>
    </Button>
  );

  if (result.counts.all === 0) {
    return (
      <AdminPage title="Drafts">
        <Card padded={false}>
          <EmptyState
            heading="Manually create orders and invoices"
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <FileText className="size-6 text-[var(--p-text-subdued)]" />
              </span>
            }
            action={createButton}
          >
            Use draft orders to take orders over the phone, email invoices to customers, and collect payments.
          </EmptyState>
        </Card>
      </AdminPage>
    );
  }

  return (
    <AdminPage title="Drafts" actions={createButton}>
      <DraftsIndex
        handle={handle}
        rows={result.rows.map((r) => ({ ...r, createdAt: formatDraftDate(r.createdAt, store.ianaTimezone) }))}
        total={result.total}
        page={result.page}
        pageSize={result.pageSize}
        counts={result.counts}
        tab={tab ?? "all"}
        q={query.q ?? ""}
      />
    </AdminPage>
  );
});
