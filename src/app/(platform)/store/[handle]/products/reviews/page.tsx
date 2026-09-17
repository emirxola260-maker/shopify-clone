import { Star } from "lucide-react";
import { AuthError, requireStore, requireStoreOrRedirect } from "@/server/session";
import { listReviewsForAdmin } from "@/server/modules/reviews";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { suspended } from "@/components/suspended";
import { listDateLabel, longDateLabel } from "../../orders/_lib/format";
import { ReviewsTable } from "./reviews-table";

export const metadata = { title: "Reviews" };

const TABS = ["pending", "published", "hidden"] as const;

/**
 * Products › Reviews: the moderation queue, built like Orders › Returns.
 *
 * Read-gated, because looking at what customers wrote is reading (the row actions re-check
 * products:write on the server, and are only drawn for a member who has it). Pending is the
 * default tab when anything is waiting, because that is the only state that needs a person.
 */
export default suspended(async function ReviewsPage({ params, searchParams }: PageProps<"/store/[handle]/products/reviews">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { products: ["read"] });
  // which buttons to draw; actions.ts checks this again whatever the answer here was
  const canWrite = await requireStore(handle, { products: ["write"] }).then(
    () => true,
    (e: unknown) => {
      if (e instanceof AuthError) return false;
      throw e;
    },
  );

  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const q = str("q")?.trim() ?? "";
  const productId = str("product")?.trim() || undefined;
  const asked = TABS.find((t) => t === str("status"));
  const first = await listReviewsForAdmin(store.id, { status: asked ?? "all", q, productId, page: Number(str("page") ?? 1) || 1 });
  // no tab was asked for: land on Pending when something is waiting, otherwise show everything
  const tab = asked ?? (!q && !productId && first.counts.PENDING > 0 ? "pending" : "all");
  const result = tab === (asked ?? "all") ? first : await listReviewsForAdmin(store.id, { status: tab, q, productId, page: 1 });

  if (first.counts.all === 0 && !q && !productId) {
    return (
      <AdminPage title="Reviews">
        <Card padded={false}>
          <EmptyState
            heading="Reviews will show here"
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <Star className="size-6 text-[var(--p-text-subdued)]" aria-hidden />
              </span>
            }
          >
            Add the <strong>Product reviews</strong> section to your product template in the theme editor, and reviews shoppers write will arrive here to be approved.
          </EmptyState>
        </Card>
      </AdminPage>
    );
  }

  // request-time (the session check above already made this render dynamic): relative day labels
  const now = new Date();
  return (
    <AdminPage title="Reviews" subtitle="Nothing a shopper writes is public until you publish it.">
      <ReviewsTable
        handle={handle}
        canWrite={canWrite}
        rows={result.rows.map(({ createdAt, repliedAt, ...r }) => ({
          ...r,
          dateLabel: listDateLabel(createdAt, now, store.ianaTimezone),
          dateTitle: longDateLabel(createdAt, store.ianaTimezone),
          repliedLabel: repliedAt ? longDateLabel(repliedAt, store.ianaTimezone) : null,
        }))}
        counts={result.counts}
        total={result.total}
        page={result.page}
        pageSize={result.pageSize}
        tab={tab}
        q={q}
        productId={productId ?? ""}
      />
    </AdminPage>
  );
});
