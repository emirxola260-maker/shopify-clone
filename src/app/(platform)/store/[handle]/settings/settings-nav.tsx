"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { adminNav, salesChannels, settingsNav, settingsSections, STAFF_SETTINGS_HREF, type NavItem, type NavResource } from "@/components/admin/nav";
import { cn } from "@/lib/utils";

/**
 * Client half of the admin navigation: the sidebar links, the settings sub-navigation and the
 * "no permission" notice. The member's section access is computed once on the server by
 * AdminSidebar (src/components/admin/sidebar.tsx) and handed to AdminSidebarNav, which shares it
 * with the settings navigation below (the settings layout renders that one with just the handle).
 */

export type SectionAccess = Record<NavResource, boolean>;

// ───────────── shared access snapshot ─────────────

let snapshot: { handle: string; access: SectionAccess } | null = null;
const listeners = new Set<() => void>();

function sameAccess(a: SectionAccess, b: SectionAccess) {
  return (Object.keys(a) as NavResource[]).every((k) => a[k] === b[k]);
}

function publishAccess(handle: string, access: SectionAccess) {
  if (snapshot?.handle === handle && sameAccess(snapshot.access, access)) return;
  snapshot = { handle, access };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The access published by the sidebar for this store; null until it has hydrated (and on the server). */
function useSectionAccess(handle: string): SectionAccess | null {
  return useSyncExternalStore(
    subscribe,
    () => (snapshot?.handle === handle ? snapshot.access : null),
    () => null,
  );
}

// ───────────── sidebar ─────────────

function NavLink({ base, item, match }: { base: string; item: NavItem; match?: string }) {
  const pathname = usePathname();
  const href = `${base}${item.href}`;
  const matchHref = `${base}${match ?? item.href}`;
  const isRoot = item.href === "";
  const active = isRoot ? pathname === base : pathname === matchHref || pathname.startsWith(`${matchHref}/`);
  const Icon = item.icon;
  return (
    <li>
      <Link
        href={href}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] font-medium text-[var(--p-text-subdued)] hover:bg-[var(--p-surface-hover)] hover:text-[var(--p-text)]",
          active && "bg-[var(--p-nav-selected)] text-[var(--p-text)] shadow-[var(--p-shadow-card)]",
        )}
      >
        <Icon className="size-4 shrink-0" />
        <span className="truncate">{item.label}</span>
      </Link>
      {active && item.children && item.children.length > 0 && (
        <ul className="mt-0.5 mb-1 space-y-0.5 pl-8">
          {item.children.map((child) => {
            const childHref = `${base}${child.href}`;
            const childActive = pathname === childHref || pathname.startsWith(`${childHref}/`);
            return (
              <li key={child.href}>
                <Link
                  href={childHref}
                  className={cn("block rounded-md px-2 py-1 text-[13px] text-[var(--p-text-subdued)] hover:text-[var(--p-text)]", childActive && "font-semibold text-[var(--p-text)]")}
                >
                  {child.label}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

/** Store admin sidebar, showing only the sections the member can read. */
export function AdminSidebarNav({ handle, access }: { handle: string; access: SectionAccess }) {
  const base = `/store/${handle}`;
  useEffect(() => publishAccess(handle, access), [handle, access]);

  const allowed = (item: NavItem) => !item.resource || access[item.resource];
  const channels = salesChannels.filter(allowed);
  // staff-only members manage people from Settings without the general settings pages
  const settings = access.settings ? settingsNav : access.staff ? { ...settingsNav, href: STAFF_SETTINGS_HREF } : null;

  return (
    <nav aria-label="Store navigation" className="flex h-full flex-col gap-4 overflow-y-auto px-3 py-3 text-sm">
      <ul className="space-y-0.5">
        {adminNav.filter(allowed).map((item) => (
          <NavLink key={item.href} base={base} item={item} />
        ))}
      </ul>
      {channels.length > 0 && (
        <div>
          <p className="mb-1 px-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--p-text-subdued)]">Sales channels</p>
          <ul className="space-y-0.5">
            {channels.map((item) => (
              <NavLink key={item.href} base={base} item={item} />
            ))}
          </ul>
        </div>
      )}
      {settings && (
        <ul className="mt-auto space-y-0.5">
          <NavLink base={base} item={settings} match={settingsNav.href} />
        </ul>
      )}
    </nav>
  );
}

/**
 * Admin pages send members without the needed permission to the store home with ?forbidden=1.
 * Say why once, then drop the flag so a reload doesn't repeat it and the next redirect can.
 */
export function ForbiddenNotice() {
  const params = useSearchParams();
  const pathname = usePathname();
  const forbidden = params.get("forbidden") === "1";
  useEffect(() => {
    if (!forbidden) return;
    toast.error("You don't have permission to view that page", {
      id: "forbidden",
      description: "Ask a store owner or admin if you need access.",
      duration: 8000,
    });
    const rest = new URLSearchParams(window.location.search);
    rest.delete("forbidden");
    window.history.replaceState(null, "", `${pathname}${rest.size ? `?${rest}` : ""}`);
  }, [forbidden, pathname]);
  return null;
}

// ───────────── settings ─────────────

export function SettingsNav({ handle, initialAccess }: { handle: string; initialAccess?: SectionAccess }) {
  const pathname = usePathname();
  // the layout passes the member's access for the first paint; the sidebar's shared copy follows role changes
  const access = useSectionAccess(handle) ?? initialAccess ?? null;
  const base = `/store/${handle}/settings`;
  // before the sidebar has shared the member's access (first paint), list every section: each page checks its own permission
  const sections = access ? settingsSections.filter((s) => access[s.resource]) : settingsSections;
  return (
    <nav aria-label="Settings" className="md:sticky md:top-4 md:self-start">
      <p className="mb-2 px-2 text-sm font-semibold">Settings</p>
      <ul className="space-y-0.5">
        {sections.map((s) => {
          const href = `${base}${s.href}`;
          const active = s.href === "" ? pathname === base : pathname === href || pathname.startsWith(`${href}/`);
          return (
            <li key={s.href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "block rounded-lg px-2 py-1.5 text-[13px] text-[var(--p-text-subdued)] hover:bg-[var(--p-surface-hover)] hover:text-[var(--p-text)]",
                  active && "bg-white font-medium text-[var(--p-text)] shadow-[var(--p-shadow-card)]",
                )}
              >
                {s.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
