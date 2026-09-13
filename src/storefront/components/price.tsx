import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";

export function Price({
  amount,
  compareAt,
  currency,
  from,
  className,
  size = "md",
}: {
  amount: number;
  compareAt?: number | null;
  currency: string;
  from?: boolean;
  className?: string;
  size?: "sm" | "md" | "lg";
}) {
  const onSale = compareAt != null && compareAt > amount;
  return (
    <div className={cn("flex flex-wrap items-baseline gap-2", size === "lg" ? "text-xl" : size === "sm" ? "text-sm" : "text-base", className)}>
      {onSale && (
        <s className="text-[color-mix(in_srgb,var(--sf-text)_55%,transparent)]" aria-label="Regular price">
          {formatMoney(compareAt, currency)}
        </s>
      )}
      <span className={cn(onSale && "text-[var(--sf-sale)]")} aria-label={onSale ? "Sale price" : "Price"}>
        {from ? "From " : ""}
        {formatMoney(amount, currency)}
      </span>
    </div>
  );
}

export function Badge({ children, tone = "neutral" }: { children: React.ReactNode; tone?: "neutral" | "sale" }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium",
        tone === "sale" ? "bg-[var(--sf-sale)] text-white" : "bg-[var(--sf-text)] text-[var(--sf-bg)]",
      )}
    >
      {children}
    </span>
  );
}
