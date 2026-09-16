import Link from "next/link";
import type { ProductCard as Card } from "@/server/storefront/queries";
import type { MarketPricing } from "@/lib/commerce/markets";
import { Badge, Price } from "./price";
import { cn } from "@/lib/utils";

export type CardOptions = { imageRatio: string; showVendor: boolean; showSecondImage: boolean };

const RATIO: Record<string, string> = { square: "aspect-square", portrait: "aspect-[4/5]", adapt: "aspect-[4/5]" };

/** `product` arrives already priced for the market (applyMarketToCard); this only prints it. */
export function ProductCard({ product, base, market, options }: { product: Card; base: string; market: MarketPricing; options: CardOptions }) {
  const onSale = product.compareAtPrice != null;
  return (
    <li className="group relative list-none">
      <Link href={`${base}/products/${product.handle}`} className="block focus:outline-none">
        <div className={cn("relative overflow-hidden rounded-[var(--sf-radius)] bg-[var(--sf-muted)]", RATIO[options.imageRatio] ?? RATIO.portrait)}>
          {product.image ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={product.image.url}
                alt={product.image.alt ?? product.title}
                loading="lazy"
                className={cn("absolute inset-0 h-full w-full object-cover transition duration-500", options.showSecondImage && product.secondImage && "group-hover:opacity-0")}
              />
              {options.showSecondImage && product.secondImage && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={product.secondImage.url} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover opacity-0 transition duration-500 group-hover:opacity-100" />
              )}
            </>
          ) : (
            <div className="absolute inset-0 grid place-items-center text-xs text-[color-mix(in_srgb,var(--sf-text)_45%,transparent)]">No image</div>
          )}
          <div className="absolute left-3 top-3 flex gap-1.5">
            {!product.available && <Badge>Sold out</Badge>}
            {product.available && onSale && <Badge tone="sale">Sale</Badge>}
          </div>
        </div>
        <div className="mt-3 space-y-1">
          {options.showVendor && product.vendor && <p className="text-xs uppercase tracking-wider opacity-60">{product.vendor}</p>}
          <h3 className="text-[15px] leading-snug underline-offset-4 group-hover:underline">{product.title}</h3>
          <Price amount={product.price} compareAt={product.compareAtPrice} market={market} from={product.priceVaries} size="sm" />
        </div>
      </Link>
    </li>
  );
}

export function ProductGrid({ children, columns = 4 }: { children: React.ReactNode; columns?: number }) {
  const cols: Record<number, string> = { 2: "sm:grid-cols-2", 3: "sm:grid-cols-2 lg:grid-cols-3", 4: "sm:grid-cols-2 lg:grid-cols-4", 5: "sm:grid-cols-3 lg:grid-cols-5" };
  return <ul className={cn("grid grid-cols-2 gap-x-4 gap-y-8", cols[columns] ?? cols[4])}>{children}</ul>;
}
