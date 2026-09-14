import Link from "next/link";
import { FileText } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { listDraftOrders, type DraftListQuery } from "@/server/modules/draft-orders";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { orderPermissions } from "../_lib/access";
import { listDateLabel, longDateLabel } from "../_lib/format";
import { DraftsIndex } from "./drafts-index";

export const metadata = { title: "Drafts" };

const TABS = ["open", "invoice_sent", "completed"] as const;

export default suspended(async function DraftsPage({ params, searchParams }: PageProps<"/store/[handle]/orders/drafts">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { orders: ["read"] });
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const tab = TABS.find((t) => t === str("status"));
  const query: DraftListQuery = { tab: tab ?? "all", q: str("q"), page: Number(str("page") ?? 1) || 1 };
  const [result, { canWrite }] = await Promise.all([listDraftOrders(store.id, query), orderPermissions(handle)]);
  const createButton = canWrite ? (
    <Button asChild>
      <Link href={`/store/${handle}/orders/drafts/new`}>Create order</Link>
    </Button>
  ) : undefined;

  if (result.counts.all === 0) {
    return (
      <AdminPage title="Drafts">
        <Card padded={false}>
          <EmptyState
            heading="Manually create orders and invoices"
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <FileText className="size-6 text-[var(--p-text-subdued)]" aria-hidden />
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

  // request-time: the session check above already made this render dynamic
  const now = new Date();
  return (
    <AdminPage title="Drafts" actions={createButton}>
      <DraftsIndex
        handle={handle}
        canWrite={canWrite}
        rows={result.rows.map(({ createdAt, ...r }) => ({ ...r, dateLabel: listDateLabel(createdAt, now, store.ianaTimezone), dateTitle: longDateLabel(createdAt, store.ianaTimezone) }))}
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
