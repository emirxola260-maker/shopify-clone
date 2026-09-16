import { formatChargedMoney, formatMarketMoney, isPresenting, type MarketPricing } from "@/lib/commerce/markets";
import { cn } from "@/lib/utils";

/**
 * Every price on the storefront. `amount` is always market money — the number the checkout will
 * charge — and this component decides how it is printed. In a market with a display currency it
 * prints the converted figure with its code; the sentence that keeps that honest is
 * <ApproximateNote>, which each surface places where its own layout wants it.
 */
export function Price({
  amount,
  compareAt,
  market,
  from,
  className,
  size = "md",
}: {
  amount: number;
  compareAt?: number | null;
  market: MarketPricing;
  from?: boolean;
  className?: string;
  size?: "sm" | "md" | "lg";
}) {
  const onSale = compareAt != null && compareAt > amount;
  return (
    <div className={cn(size === "lg" ? "text-xl" : size === "sm" ? "text-sm" : "text-base", className)}>
      <div className="flex flex-wrap items-baseline gap-2">
        {onSale && (
          <s className="text-[color-mix(in_srgb,var(--sf-text)_55%,transparent)]" aria-label="Regular price">
            {formatMarketMoney(compareAt, market)}
          </s>
        )}
        <span className={cn(onSale && "text-[var(--sf-sale)]")} aria-label={onSale ? "Sale price" : "Price"}>
          {from ? "From " : ""}
          {formatMarketMoney(amount, market)}
        </span>
      </div>
    </div>
  );
}

/**
 * "Approximate — you'll be charged $55.00 USD at checkout." Nothing when there is nothing to say.
 * The product page, the cart drawer and the cart page all print this, so the promise the storefront
 * makes about what will actually be taken is worded in exactly one place.
 */
export function ApproximateNote({ amount, market, className }: { amount: number; market: MarketPricing; className?: string }) {
  if (!isPresenting(market)) return null;
  return <p className={cn("opacity-70", className)}>Approximate — you&rsquo;ll be charged {formatChargedMoney(amount, market)} at checkout.</p>;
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
