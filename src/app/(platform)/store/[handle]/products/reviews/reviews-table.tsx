import Link from "next/link";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { Card } from "@/components/admin/page";
import { StatusBadge } from "@/components/admin/fields";
import { cn } from "@/lib/utils";
import { RATINGS, reviewStatusLabel, starFill, ratingLabel, type ReviewStatus } from "@/lib/commerce/reviews";
import { ReviewRowActions } from "./review-row-actions";

export type ReviewRow = {
  id: string;
  rating: number;
  title: string | null;
  body: string;
  authorName: string;
  email: string | null;
  status: ReviewStatus;
  verifiedPurchase: boolean;
  reply: string | null;
  repliedLabel: string | null;
  dateLabel: string;
  dateTitle: string;
  product: { id: string; title: string };
  order: { id: string; name: string } | null;
};

const TABS = [
  { key: "all", label: "All" },
  { key: "pending", label: "Pending", status: "PENDING" },
  { key: "published", label: "Published", status: "PUBLISHED" },
  { key: "hidden", label: "Hidden", status: "HIDDEN" },
] as const;

const TONES: Record<ReviewStatus, "info" | "success" | "neutral"> = { PENDING: "info", PUBLISHED: "success", HIDDEN: "neutral" };

/**
 * The reviews list. Tabs, search, the ?product filter and paging are plain links and a GET form —
 * server-rendered, like returns-table.tsx — and only the four row actions ship JavaScript.
 */
export function ReviewsTable({
  handle,
  canWrite,
  rows,
  counts,
  total,
  page,
  pageSize,
  tab,
  q,
  productId,
}: {
  handle: string;
  canWrite: boolean;
  rows: ReviewRow[];
  counts: Record<string, number>;
  total: number;
  page: number;
  pageSize: number;
  tab: string;
  q: string;
  productId: string;
}) {
  const base = `/store/${handle}/products/reviews`;
  const href = (changes: Record<string, string | number | null>) => {
    const sp = new URLSearchParams();
    const merged: Record<string, string | number | null> = { status: tab === "all" ? null : tab, q: q || null, product: productId || null, page: null, ...changes };
    for (const [k, v] of Object.entries(merged)) if (v) sp.set(k, String(v));
    return `${base}${sp.size ? `?${sp}` : ""}`;
  };
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);

  return (
    <Card padded={false}>
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--p-border)] px-3 py-2">
        <nav aria-label="Filter reviews" className="flex flex-wrap gap-1">
          {TABS.map((t) => {
            const count = t.key === "all" ? counts.all : (counts[t.status] ?? 0);
            return (
              <Link
                key={t.key}
                href={href({ status: t.key === "all" ? null : t.key, page: null })}
                aria-current={tab === t.key ? "page" : undefined}
                className={cn("rounded-lg px-2.5 py-1 text-[13px] font-medium", tab === t.key ? "bg-[var(--p-surface-selected)] text-[var(--p-text)]" : "text-[var(--p-text-subdued)] hover:bg-[var(--p-surface-hover)]")}
              >
                {t.label}
                {count > 0 && <span className="ml-1.5 text-xs text-[var(--p-text-subdued)]">{count}</span>}
              </Link>
            );
          })}
        </nav>
        <form action={base} className="ml-auto flex items-center gap-1">
          {tab !== "all" && <input type="hidden" name="status" value={tab} />}
          {productId && <input type="hidden" name="product" value={productId} />}
          <span className="flex h-8 items-center gap-1.5 rounded-lg border border-[var(--p-border-strong)] bg-white px-2 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
            <Search className="size-3.5 text-[var(--p-text-subdued)]" aria-hidden />
            <input name="q" defaultValue={q} aria-label="Search reviews" placeholder="Reviewer or product" className="w-44 bg-transparent text-[13px] outline-none" />
          </span>
        </form>
      </div>

      {productId && (
        <p className="border-b border-[var(--p-border)] px-4 py-2 text-[13px] text-[var(--p-text-subdued)]">
          Showing one product&apos;s reviews.{" "}
          <Link href={href({ product: null })} className="text-[var(--p-link)] hover:underline">
            Show all products
          </Link>
        </p>
      )}

      {rows.length === 0 ? (
        <p className="px-4 py-10 text-center text-[13px] text-[var(--p-text-subdued)]">No reviews match this filter.</p>
      ) : (
        <ul>
          {rows.map((r) => (
            <li key={r.id} data-review-row={r.id} className="border-b border-[var(--p-border)] px-4 py-3 last:border-b-0">
              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                <Stars rating={r.rating} />
                <StatusBadge tone={TONES[r.status]}>{reviewStatusLabel(r.status)}</StatusBadge>
                <span className="font-medium">{r.authorName}</span>
                <span className="text-[var(--p-text-subdued)]">{r.email}</span>
                {r.verifiedPurchase && <StatusBadge tone="success">Verified purchase{r.order ? ` · ${r.order.name}` : ""}</StatusBadge>}
                <span className="ml-auto text-[var(--p-text-subdued)]" title={r.dateTitle}>
                  {r.dateLabel}
                </span>
              </div>
              <p className="mt-1 text-[13px] text-[var(--p-text-subdued)]">
                on{" "}
                <Link href={`/store/${handle}/products/${r.product.id}`} className="text-[var(--p-link)] hover:underline">
                  {r.product.title}
                </Link>
                {!productId && (
                  <>
                    {" · "}
                    <Link href={href({ product: r.product.id, page: null })} className="hover:underline">
                      only this product
                    </Link>
                  </>
                )}
              </p>
              {r.title && <p className="mt-2 text-sm font-medium">{r.title}</p>}
              <p className="mt-1 text-sm whitespace-pre-line">{r.body}</p>
              {r.reply && (
                <div className="mt-2 border-l-2 border-[var(--p-border-strong)] pl-3">
                  <p className="text-xs text-[var(--p-text-subdued)]">Your reply{r.repliedLabel ? ` · ${r.repliedLabel}` : ""}</p>
                  <p className="mt-0.5 text-sm whitespace-pre-line">{r.reply}</p>
                </div>
              )}
              {canWrite && <ReviewRowActions handle={handle} id={r.id} status={r.status} reply={r.reply} authorName={r.authorName} />}
            </li>
          ))}
        </ul>
      )}

      {total > pageSize && (
        <div className="flex items-center justify-between gap-2 border-t border-[var(--p-border)] px-4 py-2 text-[13px] text-[var(--p-text-subdued)]">
          <span>
            {from}–{to} of {total}
          </span>
          <span className="flex gap-1">
            <PageLink href={href({ page: page - 1 })} disabled={page <= 1} label="Previous page">
              <ChevronLeft className="size-4" aria-hidden />
            </PageLink>
            <PageLink href={href({ page: page + 1 })} disabled={to >= total} label="Next page">
              <ChevronRight className="size-4" aria-hidden />
            </PageLink>
          </span>
        </div>
      )}
    </Card>
  );
}

/** The rating, drawn once and named once: a screen reader hears the number, not five shapes. */
function Stars({ rating }: { rating: number }) {
  return (
    <span role="img" aria-label={ratingLabel(rating, 1)} className="inline-flex items-center gap-0.5 text-[#8a6d1f]">
      {RATINGS.map((position) => (
        <span key={position} aria-hidden className={cn("text-sm leading-none", starFill(rating, position) === "empty" && "opacity-25")}>
          ★
        </span>
      ))}
    </span>
  );
}

function PageLink({ href, disabled, label, children }: { href: string; disabled: boolean; label: string; children: React.ReactNode }) {
  if (disabled) {
    return (
      <span aria-disabled className="grid size-7 place-items-center rounded-md opacity-40" aria-label={label}>
        {children}
      </span>
    );
  }
  return (
    <Link href={href} aria-label={label} className="grid size-7 place-items-center rounded-md hover:bg-[var(--p-surface-hover)]">
      {children}
    </Link>
  );
}
