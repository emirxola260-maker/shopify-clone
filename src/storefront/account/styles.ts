/** Shared storefront form styling for the account pages (theme colors via --sf-* variables). */
export const inputClass =
  "h-12 w-full rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_22%,transparent)] bg-transparent px-3 text-[15px] outline-none focus:border-[var(--sf-text)] aria-[invalid=true]:border-[var(--sf-sale)] disabled:opacity-60";

export const labelTextClass = "mb-1.5 block text-sm";

export const errorTextClass = "mt-1 block text-xs text-[var(--sf-sale)]";

export const cardClass = "rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_12%,transparent)]";

export const linkButtonClass = "text-sm underline underline-offset-4 disabled:cursor-not-allowed disabled:no-underline disabled:opacity-50";

export const pillClass = "inline-flex items-center whitespace-nowrap rounded-full bg-[var(--sf-muted)] px-2.5 py-0.5 text-xs";
