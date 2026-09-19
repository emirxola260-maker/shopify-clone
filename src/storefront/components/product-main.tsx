"use client";

import { useEffect, useId, useState, useTransition } from "react";
import { useSearchParams } from "next/navigation";
import { Minus, Plus } from "lucide-react";
import { useStorefront } from "@/storefront/context";
import { ApproximateNote } from "@/storefront/components/price";
import { addToCartAction } from "@/storefront/actions";
import type { StorefrontProduct } from "@/server/storefront/queries";
import { cn } from "@/lib/utils";

export type ProductBlock = { id: string; type: string; settings: Record<string, unknown> };

/**
 * Product page body: gallery + info column. Owns the selected-variant state so the
 * gallery, price, picker, stock message and add-to-cart stay in sync. Server-rendered
 * pieces (description, collapsible tabs) arrive through `slots`.
 */
export function ProductMain({
  product,
  blocks,
  slots,
  mediaSize,
}: {
  product: StorefrontProduct;
  blocks: ProductBlock[];
  slots: Record<string, React.ReactNode>;
  mediaSize: "small" | "medium" | "large";
}) {
  const { storeId, money, market, setCart, openDrawer, cartType, href } = useStorefront();

  const searchParams = useSearchParams();
  const initialVariant =
    product.variants.find((x) => x.id === searchParams.get("variant")) ?? product.variants.find((v) => v.available) ?? product.variants[0];

  const [selected, setSelected] = useState<string[]>(initialVariant.options);
  const [quantity, setQuantity] = useState(1);
  const [message, setMessage] = useState<{ tone: "error" | "ok"; text: string } | null>(null);
  const [pending, start] = useTransition();

  /**
   * Buying a gift card for somebody else. Off by default, because most gift cards are bought by the
   * person who will use them — and a card with no recipient goes to the buyer, which is what the
   * mailer has always done. One recipient per add: buying for two people is adding it twice, and
   * the cart keeps those as two lines.
   */
  const fieldId = useId();
  const [sendAsGift, setSendAsGift] = useState(false);
  const [giftEmail, setGiftEmail] = useState("");
  const [giftName, setGiftName] = useState("");
  const [giftMessage, setGiftMessage] = useState("");

  const variant = product.variants.find((v) => v.options.every((o, i) => o === selected[i]));
  const [activeMedia, setActiveMedia] = useState<string | null>(variant?.mediaId ?? product.media[0]?.id ?? null);

  /** Choose an option value; the gallery follows the new variant's image. */
  const choose = (optionIndex: number, value: string) => {
    const next = selected.map((x, k) => (k === optionIndex ? value : x));
    setSelected(next);
    const v = product.variants.find((x) => x.options.every((o, i) => o === next[i]));
    if (v?.mediaId) setActiveMedia(v.mediaId);
  };

  useEffect(() => {
    if (!variant) return;
    const url = new URL(window.location.href);
    if (product.variants.length > 1) url.searchParams.set("variant", variant.id);
    window.history.replaceState(null, "", url);
  }, [variant, product.variants.length]);

  /** Is some variant with this value (given the other current selections) purchasable? */
  const valueAvailable = (optionIndex: number, value: string) =>
    product.variants.some((v) => v.available && v.options[optionIndex] === value && v.options.every((o, i) => i === optionIndex || o === selected[i]));

  const gift = product.isGiftCard && sendAsGift;

  const addToCart = () => {
    if (!variant) return;
    // said here rather than left to the server, so the buyer is not told after a round trip
    if (gift && !giftEmail.trim()) return setMessage({ tone: "error", text: "Enter the email address of the person receiving this gift card" });
    start(async () => {
      setMessage(null);
      const res = await addToCartAction(storeId, variant.id, quantity, gift ? { email: giftEmail, name: giftName, message: giftMessage } : null);
      setCart(res.cart);
      if (!res.ok) return setMessage({ tone: "error", text: res.error });
      // cleared so the next add is a new person, not a second card for the same one by accident
      setSendAsGift(false);
      setGiftEmail("");
      setGiftName("");
      setGiftMessage("");
      if (cartType === "drawer") openDrawer();
      else setMessage({ tone: "ok", text: "Added to your cart" });
    });
  };

  const media = product.media;
  const active = media.find((m) => m.id === activeMedia) ?? media[0];
  const grid = { small: "md:grid-cols-[2fr_3fr]", medium: "md:grid-cols-2", large: "md:grid-cols-[3fr_2fr]" }[mediaSize];

  return (
    <div className={cn("grid gap-10", grid)}>
      <div className="space-y-3">
        <div className="relative aspect-square overflow-hidden rounded-[var(--sf-radius)] bg-[var(--sf-muted)]">
          {active ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={active.url} alt={active.alt} className="h-full w-full object-cover" />
          ) : (
            <div className="grid h-full place-items-center text-sm opacity-50">No image</div>
          )}
        </div>
        {media.length > 1 && (
          <ul className="grid grid-cols-5 gap-2">
            {media.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => setActiveMedia(m.id)}
                  aria-label={`Show image: ${m.alt}`}
                  aria-current={m.id === active?.id}
                  className={cn("aspect-square w-full overflow-hidden rounded-[calc(var(--sf-radius)*0.6)] border-2", m.id === active?.id ? "border-[var(--sf-text)]" : "border-transparent")}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={m.url} alt="" className="h-full w-full object-cover" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="space-y-6 md:sticky md:top-24 md:self-start">
        {blocks.map((block) => {
          switch (block.type) {
            case "vendor":
              return product.vendor ? (
                <p key={block.id} className="text-xs uppercase tracking-[0.2em] opacity-60">
                  {product.vendor}
                </p>
              ) : null;
            case "title":
              return (
                <h1 key={block.id} className="sf-heading text-[calc(2.25rem*var(--sf-heading-scale))] leading-tight">
                  {product.title}
                </h1>
              );
            case "price":
              return (
                <div key={block.id} className="space-y-1">
                  <div className="flex flex-wrap items-center gap-3 text-xl">
                    {variant?.compareAtPrice && <s className="opacity-50">{money(variant.compareAtPrice)}</s>}
                    <span className={cn(variant?.compareAtPrice && "text-[var(--sf-sale)]")}>{variant ? money(variant.price) : "Unavailable"}</span>
                    {variant?.compareAtPrice && <span className="rounded-full bg-[var(--sf-sale)] px-2.5 py-0.5 text-xs text-white">Sale</span>}
                    {variant && !variant.available && <span className="rounded-full bg-[var(--sf-text)] px-2.5 py-0.5 text-xs text-[var(--sf-bg)]">Sold out</span>}
                  </div>
                  {/* the page prints one currency and the checkout charges another: say which, next to the number */}
                  {variant && <ApproximateNote amount={variant.price} market={market} className="text-sm" />}
                </div>
              );
            case "variant_picker":
              if (product.options.length === 0) return null;
              return (
                <div key={block.id} className="space-y-5">
                  {product.options.map((option, i) =>
                    block.settings.style === "dropdown" ? (
                      <label key={option.name} className="block space-y-2">
                        <span className="text-sm">{option.name}</span>
                        <select
                          className="h-11 w-full rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_25%,transparent)] bg-transparent px-3"
                          value={selected[i]}
                          onChange={(e) => choose(i, e.target.value)}
                        >
                          {option.values.map((v) => (
                            <option key={v.name} value={v.name}>
                              {v.name}
                              {valueAvailable(i, v.name) ? "" : " – Sold out"}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <fieldset key={option.name} className="space-y-2">
                        <legend className="mb-2 text-sm">
                          {option.name}: <span className="opacity-70">{selected[i]}</span>
                        </legend>
                        <div className="flex flex-wrap gap-2">
                          {option.values.map((v) => {
                            const isSelected = selected[i] === v.name;
                            const available = valueAvailable(i, v.name);
                            return (
                              <button
                                key={v.name}
                                type="button"
                                aria-pressed={isSelected}
                                onClick={() => choose(i, v.name)}
                                className={cn(
                                  "min-w-12 rounded-full border px-4 py-2 text-sm transition",
                                  isSelected ? "border-[var(--sf-text)] bg-[var(--sf-text)] text-[var(--sf-bg)]" : "border-[color-mix(in_srgb,var(--sf-text)_25%,transparent)] hover:border-[var(--sf-text)]",
                                  !available && "line-through opacity-50",
                                )}
                              >
                                {v.swatchColor && <span className="mr-2 inline-block size-3 rounded-full align-middle" style={{ background: v.swatchColor }} />}
                                {v.name}
                              </button>
                            );
                          })}
                        </div>
                      </fieldset>
                    ),
                  )}
                </div>
              );
            case "quantity_selector":
              return (
                <div key={block.id} className="space-y-2">
                  <span className="text-sm">Quantity</span>
                  <div className="inline-flex items-center rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_25%,transparent)]">
                    <button type="button" aria-label="Decrease quantity" className="px-3 py-2.5" onClick={() => setQuantity((q) => Math.max(1, q - 1))}>
                      <Minus className="size-4" />
                    </button>
                    <input
                      aria-label="Quantity"
                      inputMode="numeric"
                      className="w-12 bg-transparent text-center outline-none"
                      value={quantity}
                      onChange={(e) => setQuantity(Math.max(1, Math.min(999, Number(e.target.value.replace(/\D/g, "")) || 1)))}
                    />
                    <button type="button" aria-label="Increase quantity" className="px-3 py-2.5" onClick={() => setQuantity((q) => Math.min(999, q + 1))}>
                      <Plus className="size-4" />
                    </button>
                  </div>
                  {variant?.quantityAvailable != null && variant.quantityAvailable > 0 && variant.quantityAvailable <= 5 && (
                    <p className="text-sm text-[var(--sf-sale)]">Only {variant.quantityAvailable} left in stock</p>
                  )}
                </div>
              );
            case "buy_buttons":
              return (
                <div key={block.id} className="space-y-3">
                  {product.isGiftCard && (
                    <div className="space-y-3 rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_20%,transparent)] p-4 text-sm">
                      {/* every field names its control with htmlFor: a wrapping label gave the checkbox
                          the accessible name "on", which is what a screen reader would have read out */}
                      <div className="flex items-start gap-2.5">
                        <input
                          id={`${fieldId}-gift`}
                          type="checkbox"
                          className="mt-1"
                          checked={sendAsGift}
                          aria-describedby={`${fieldId}-gift-help`}
                          onChange={(e) => setSendAsGift(e.target.checked)}
                        />
                        <div>
                          <label htmlFor={`${fieldId}-gift`}>Send this gift card to someone else</label>
                          <span id={`${fieldId}-gift-help`} className="mt-0.5 block text-xs opacity-60">
                            We email the code to them. Leave this off and it comes to you.
                          </span>
                        </div>
                      </div>
                      {sendAsGift && (
                        <div className="space-y-3">
                          <div className="space-y-1">
                            <label htmlFor={`${fieldId}-gift-email`} className="block">
                              Their email
                            </label>
                            <input
                              id={`${fieldId}-gift-email`}
                              type="email"
                              required
                              autoComplete="off"
                              value={giftEmail}
                              onChange={(e) => setGiftEmail(e.target.value)}
                              className="h-11 w-full rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_25%,transparent)] bg-transparent px-3 outline-none focus-visible:border-[var(--sf-accent)]"
                            />
                          </div>
                          <div className="space-y-1">
                            <label htmlFor={`${fieldId}-gift-name`} className="block">
                              Their name <span className="opacity-60">(optional)</span>
                            </label>
                            <input
                              id={`${fieldId}-gift-name`}
                              type="text"
                              maxLength={255}
                              autoComplete="off"
                              value={giftName}
                              onChange={(e) => setGiftName(e.target.value)}
                              className="h-11 w-full rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_25%,transparent)] bg-transparent px-3 outline-none focus-visible:border-[var(--sf-accent)]"
                            />
                          </div>
                          <div className="space-y-1">
                            <label htmlFor={`${fieldId}-gift-message`} className="block">
                              Message <span className="opacity-60">(optional)</span>
                            </label>
                            <textarea
                              id={`${fieldId}-gift-message`}
                              rows={3}
                              maxLength={1000}
                              value={giftMessage}
                              onChange={(e) => setGiftMessage(e.target.value)}
                              className="w-full rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_25%,transparent)] bg-transparent p-3 outline-none focus-visible:border-[var(--sf-accent)]"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  <button type="button" onClick={addToCart} disabled={!variant || !variant.available || pending} className="sf-button w-full disabled:cursor-not-allowed disabled:opacity-50">
                    {!variant ? "Unavailable" : !variant.available ? "Sold out" : pending ? "Adding…" : "Add to cart"}
                  </button>
                  {message && (
                    <p role="status" className={cn("text-sm", message.tone === "error" ? "text-[var(--sf-sale)]" : "")}>
                      {message.text}{" "}
                      {message.tone === "ok" && (
                        <a href={href("/cart")} className="underline underline-offset-4">
                          View cart
                        </a>
                      )}
                    </p>
                  )}
                </div>
              );
            default:
              return slots[block.id] ? <div key={block.id}>{slots[block.id]}</div> : null;
          }
        })}
      </div>
    </div>
  );
}
