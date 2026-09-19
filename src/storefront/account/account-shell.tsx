import Link from "next/link";
import { cn } from "@/lib/utils";
import { LogoutButton } from "./logout-button";
import { cardClass } from "./styles";

export type AccountSection = "orders" | "addresses" | "profile" | "reviews";

const SECTIONS: { key: AccountSection; label: string; path: string }[] = [
  { key: "orders", label: "Orders", path: "/account" },
  { key: "addresses", label: "Addresses", path: "/account/addresses" },
  { key: "profile", label: "Profile", path: "/account/profile" },
  { key: "reviews", label: "Reviews", path: "/account/reviews" },
];

const navItem = "block whitespace-nowrap rounded-[var(--sf-radius)] px-3 py-2 text-sm transition hover:bg-[var(--sf-muted)]";

/** Frame of every signed-in account page: greeting, section navigation, log out and the section title. */
export function AccountShell({
  base,
  active,
  title,
  customer,
  children,
}: {
  base: string;
  active: AccountSection;
  title: string;
  customer: { firstName: string | null; email: string | null };
  children: React.ReactNode;
}) {
  return (
    <div className="mx-auto w-full max-w-[var(--sf-page-width)] px-5 py-10 sm:py-14">
      <div className="border-b border-[color-mix(in_srgb,var(--sf-text)_10%,transparent)] pb-6">
        <p className="sf-heading text-[calc(1.25rem*var(--sf-heading-scale))]">{customer.firstName ? `Hi, ${customer.firstName}` : "Your account"}</p>
        {customer.email && <p className="mt-1 text-sm opacity-60">{customer.email}</p>}
      </div>
      <div className="mt-8 grid gap-8 md:grid-cols-[12rem_1fr] md:gap-12">
        <nav aria-label="Account">
          <ul className="-mx-3 flex gap-1 overflow-x-auto md:mx-0 md:flex-col">
            {SECTIONS.map((s) => (
              <li key={s.key}>
                <Link href={`${base}${s.path}`} aria-current={s.key === active ? "page" : undefined} className={cn(navItem, s.key === active && "bg-[var(--sf-muted)] font-medium")}>
                  {s.label}
                </Link>
              </li>
            ))}
            <li>
              <LogoutButton className={cn(navItem, "w-full text-left")} />
            </li>
          </ul>
        </nav>
        <section aria-labelledby="account-section-title" className="min-w-0">
          <h1 id="account-section-title" className="sf-heading mb-6 text-[calc(1.75rem*var(--sf-heading-scale))]">
            {title}
          </h1>
          {children}
        </section>
      </div>
    </div>
  );
}

/** Shown on every account page when the store has turned customer accounts off. */
export function AccountsUnavailable({ base }: { base: string }) {
  return (
    <div className="mx-auto max-w-xl px-5 py-24 text-center">
      <h1 className="sf-heading text-[calc(1.875rem*var(--sf-heading-scale))]">Customer accounts aren&apos;t available</h1>
      <p className="mt-4 opacity-75">This store doesn&apos;t offer customer accounts. To check on an order, use the link in your order confirmation email.</p>
      <Link href={`${base}/`} className="sf-button mt-8">
        Continue shopping
      </Link>
    </div>
  );
}

export function AccountSkeleton() {
  return (
    <div className="mx-auto w-full max-w-[var(--sf-page-width)] animate-pulse px-5 py-10 sm:py-14" aria-hidden="true">
      <div className="h-7 w-48 rounded bg-[var(--sf-muted)]" />
      <div className="mt-8 grid gap-8 md:grid-cols-[12rem_1fr] md:gap-12">
        <div className="h-32 rounded bg-[var(--sf-muted)]" />
        <div className={cn(cardClass, "h-64 bg-[var(--sf-muted)]")} />
      </div>
    </div>
  );
}
