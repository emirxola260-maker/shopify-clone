import Link from "next/link";
import { ImageIcon } from "lucide-react";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { LineView } from "./types";

/** Line items of one fulfillment order / fulfillment / removed group, Polaris resource-list style. */
export function LineItemList({ lines, currency, removed, label }: { lines: LineView[]; currency: string; removed?: boolean; label: string }) {
  return (
    <ul aria-label={label} className="divide-y divide-[var(--p-border)]">
      {lines.map((l) => (
        <LineItemRow key={l.key} line={l} currency={currency} removed={removed} />
      ))}
    </ul>
  );
}

function LineItemRow({ line, currency, removed }: { line: LineView; currency: string; removed?: boolean }) {
  const discounted = line.unitPrice !== line.originalUnitPrice;
  const qty = removed ? (line.struckQuantity ?? 0) : line.quantity;
  return (
    <li className={cn("flex gap-3 py-3 text-[13px] first:pt-1 last:pb-1", removed && "text-[var(--p-text-subdued)]")}>
      <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
        {line.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={line.imageUrl} alt="" className="h-full w-full object-cover" />
        ) : (
          <ImageIcon className="size-4 text-[var(--p-text-subdued)]" aria-hidden />
        )}
      </span>
      <div className="min-w-0 flex-1">
        {line.productHref ? (
          <Link href={line.productHref} className="font-medium text-[var(--p-link)] hover:underline">
            {line.title}
          </Link>
        ) : (
          <span className="font-medium">{line.title}</span>
        )}
        {line.variantTitle && (
          <div className="mt-0.5">
            <span className="inline-flex rounded-md bg-[var(--p-surface-selected)] px-1.5 py-px text-xs text-[var(--p-text)]">{line.variantTitle}</span>
          </div>
        )}
        {line.sku && <div className="mt-0.5 text-xs text-[var(--p-text-subdued)]">SKU: {line.sku}</div>}
        {line.added && (
          <div className="mt-0.5">
            <span className="inline-flex rounded-md bg-[var(--p-surface-secondary)] px-1.5 py-px text-xs text-[var(--p-text-subdued)]">Added by an edit</span>
          </div>
        )}
      </div>
      <div className="shrink-0 text-right whitespace-nowrap text-[var(--p-text-subdued)] sm:w-40">
        {discounted && <s className="mr-1 text-xs">{formatMoney(line.originalUnitPrice, currency)}</s>}
        {formatMoney(line.unitPrice, currency)} ×{" "}
        {removed ? (
          <s aria-label={`${qty} removed`}>{qty}</s>
        ) : line.struckQuantity !== null ? (
          <>
            <s className="mr-1" aria-label={`${line.struckQuantity} originally`}>
              {line.struckQuantity}
            </s>
            <span>{line.quantity}</span>
          </>
        ) : (
          line.quantity
        )}
      </div>
      <div className={cn("w-20 shrink-0 text-right whitespace-nowrap", removed && "line-through")}>{formatMoney(line.total, currency)}</div>
    </li>
  );
}
