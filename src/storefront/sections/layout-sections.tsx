import Link from "next/link";
import { Suspense } from "react";
import { cookies } from "next/headers";
import { cacheLife } from "next/cache";
import { getMenu, listPolicies } from "@/server/storefront/queries";
import { getCart } from "@/server/modules/cart";
import { policyHandle } from "@/server/modules/menus";
import { HeaderClient, CartCountBadge } from "@/storefront/components/header-client";
import { settingValue, type SectionSchema } from "@/storefront/theme/types";
import type { SectionDefinition, SectionProps } from "./types";

// ───────────── Announcement bar ─────────────
const announcementSchema: SectionSchema = {
  type: "announcement-bar",
  name: "Announcement bar",
  enabledOn: "header",
  settings: [{ id: "show", type: "checkbox", label: "Show announcement", default: true }],
  blocks: [
    {
      type: "announcement",
      name: "Announcement",
      settings: [
        { id: "text", type: "text", label: "Text", default: "Welcome to our store" },
        { id: "link", type: "url", label: "Link" },
      ],
    },
  ],
  maxBlocks: 3,
};

function AnnouncementBar({ section, ctx }: SectionProps) {
  if (settingValue<boolean>(announcementSchema.settings, section.settings, "show") === false) return null;
  const blocks = (section.block_order ?? []).map((id) => section.blocks?.[id]).filter((b) => b && !b.disabled);
  if (blocks.length === 0) return null;
  const first = blocks[0]!;
  const text = String(first.settings.text ?? "");
  const link = typeof first.settings.link === "string" && first.settings.link ? first.settings.link : null;
  return (
    <div className="bg-[var(--sf-text)] px-4 py-2 text-center text-xs tracking-wide text-[var(--sf-bg)]">
      {link ? (
        <Link href={link.startsWith("/") ? `${ctx.sf.base}${link}` : link} className="underline-offset-4 hover:underline">
          {text}
        </Link>
      ) : (
        text
      )}
    </div>
  );
}

// ───────────── Header ─────────────
const headerSchema: SectionSchema = {
  type: "header",
  name: "Header",
  enabledOn: "header",
  settings: [
    { id: "menu", type: "menu", label: "Menu", default: "main-menu" },
    {
      id: "logo_position",
      type: "select",
      label: "Logo position",
      default: "left",
      options: [
        { value: "left", label: "Left" },
        { value: "center", label: "Center" },
      ],
    },
    { id: "sticky", type: "checkbox", label: "Sticky header", default: true },
  ],
};

async function Header({ section, ctx }: SectionProps) {
  const menuHandle = settingValue<string>(headerSchema.settings, section.settings, "menu");
  const menu = await getMenu(ctx.sf.store.id, menuHandle);
  const logo = typeof ctx.settings.logo === "string" ? ctx.settings.logo : null;
  return (
    <HeaderClient
      storeName={ctx.sf.store.name}
      logoUrl={logo}
      logoWidth={Number(ctx.settings.logo_width ?? 120)}
      menu={menu}
      sticky={settingValue<boolean>(headerSchema.settings, section.settings, "sticky")}
      centered={settingValue<string>(headerSchema.settings, section.settings, "logo_position") === "center"}
      accounts={ctx.sf.store.customerAccounts !== "DISABLED"}
      cartSlot={
        <Suspense fallback={null}>
          <CartCount storeId={ctx.sf.store.id} />
        </Suspense>
      }
    />
  );
}

async function CartCount({ storeId }: { storeId: string }) {
  const cartId = (await cookies()).get(`cart_${storeId}`)?.value ?? null;
  const cart = await getCart(storeId, cartId);
  return <CartCountBadge initialCart={cart} />;
}

// ───────────── Footer ─────────────
const footerSchema: SectionSchema = {
  type: "footer",
  name: "Footer",
  enabledOn: "footer",
  settings: [
    { id: "menu", type: "menu", label: "Menu", default: "footer" },
    { id: "heading", type: "text", label: "About heading", default: "" },
    { id: "text", type: "textarea", label: "About text", default: "" },
    { id: "show_policies", type: "checkbox", label: "Show policy links", default: true },
    { id: "show_social", type: "checkbox", label: "Show social media icons", default: true },
  ],
};

const SOCIAL: { id: string; label: string }[] = [
  { id: "social_instagram", label: "Instagram" },
  { id: "social_facebook", label: "Facebook" },
  { id: "social_tiktok", label: "TikTok" },
  { id: "social_x", label: "X" },
  { id: "social_youtube", label: "YouTube" },
];

/** Current year, cached so prerendering never reads the clock directly. */
async function currentYear() {
  "use cache";
  cacheLife("days");
  return new Date().getFullYear();
}

async function Footer({ section, ctx }: SectionProps) {
  const s = (id: string) => settingValue<string | boolean>(footerSchema.settings, section.settings, id);
  const [menu, policies] = await Promise.all([getMenu(ctx.sf.store.id, String(s("menu"))), s("show_policies") ? listPolicies(ctx.sf.store.id) : Promise.resolve([])]);
  const socials = SOCIAL.filter((x) => typeof ctx.settings[x.id] === "string" && ctx.settings[x.id]);
  const year = new Date(ctx.sf.store.createdAt).getFullYear();
  const now = await currentYear();
  return (
    <footer className="mt-24 border-t border-[color-mix(in_srgb,var(--sf-text)_12%,transparent)]">
      <div className="mx-auto grid max-w-[var(--sf-page-width)] gap-10 px-5 py-14 sm:grid-cols-2 lg:grid-cols-4">
        <div className="lg:col-span-2">
          <p className="sf-heading text-lg">{s("heading") || ctx.sf.store.name}</p>
          {s("text") && <p className="mt-3 max-w-md text-sm opacity-75">{String(s("text"))}</p>}
          {s("show_social") && socials.length > 0 && (
            <ul className="mt-5 flex flex-wrap gap-4 text-sm">
              {socials.map((x) => (
                <li key={x.id}>
                  <a href={String(ctx.settings[x.id])} target="_blank" rel="noreferrer" className="underline-offset-4 hover:underline">
                    {x.label}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
        {menu.length > 0 && (
          <nav aria-label="Footer">
            <p className="text-sm font-medium">Quick links</p>
            <ul className="mt-3 space-y-2 text-sm opacity-80">
              {menu.map((item) => (
                <li key={item.title + item.url}>
                  <Link href={item.url.startsWith("/") ? `${ctx.sf.base}${item.url}` : item.url} className="hover:underline">
                    {item.title}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </div>
      <div className="border-t border-[color-mix(in_srgb,var(--sf-text)_8%,transparent)]">
        <div className="mx-auto flex max-w-[var(--sf-page-width)] flex-wrap items-center justify-between gap-3 px-5 py-5 text-xs opacity-70">
          <p>
            © {year >= now ? now : `${year}–${now}`} {ctx.sf.store.name}
          </p>
          {policies.length > 0 && (
            <ul className="flex flex-wrap gap-4">
              {policies.map((p) => (
                <li key={p.type}>
                  <Link href={`${ctx.sf.base}/policies/${policyHandle(p.type)}`} className="hover:underline">
                    {p.title}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </footer>
  );
}

export const layoutSections: Record<string, SectionDefinition> = {
  "announcement-bar": { schema: announcementSchema, Component: AnnouncementBar },
  header: { schema: headerSchema, Component: Header },
  footer: { schema: footerSchema, Component: Footer },
};
