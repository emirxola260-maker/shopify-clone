import { Undo2 } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { listReturns } from "@/server/modules/orders/returns";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { suspended } from "@/components/suspended";
import { listDateLabel, longDateLabel } from "../_lib/format";
import { ReturnsTable } from "./returns-table";

export const metadata = { title: "Returns" };

const TABS = ["requested", "open", "closed", "declined"] as const;

export default suspended(async function ReturnsPage({ params, searchParams }: PageProps<"/store/[handle]/orders/returns">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { orders: ["read"] });
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const tab = TABS.find((t) => t === str("status")) ?? "all";
  const q = str("q")?.trim() ?? "";
  const result = await listReturns(store.id, { status: tab, q, page: Number(str("page") ?? 1) || 1 });

  if (result.counts.all === 0 && !q) {
    return (
      <AdminPage title="Returns">
        <Card padded={false}>
          <EmptyState
            heading="Returns will show here"
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <Undo2 className="size-6 text-[var(--p-text-subdued)]" aria-hidden />
              </span>
            }
          >
            Start a return from an order that has shipped: open the order and choose <strong>Return items</strong>.
          </EmptyState>
        </Card>
      </AdminPage>
    );
  }

  // request-time (the session check above already made this render dynamic): relative day labels
  const now = new Date();
  return (
    <AdminPage title="Returns">
      <ReturnsTable
        handle={handle}
        rows={result.rows.map(({ createdAt, ...r }) => ({ ...r, dateLabel: listDateLabel(createdAt, now, store.ianaTimezone), dateTitle: longDateLabel(createdAt, store.ianaTimezone) }))}
        counts={result.counts}
        total={result.total}
        page={result.page}
        pageSize={result.pageSize}
        tab={tab}
        q={q}
      />
    </AdminPage>
  );
});
