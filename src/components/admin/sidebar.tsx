"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { adminNav, salesChannels, settingsNav, type NavItem } from "./nav";

function NavLink({ base, item }: { base: string; item: NavItem }) {
  const pathname = usePathname();
  const href = `${base}${item.href}`;
  const isRoot = item.href === "";
  const active = isRoot ? pathname === base : pathname === href || pathname.startsWith(`${href}/`);
  const Icon = item.icon;
  return (
    <li>
      <Link
        href={href}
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
                  className={cn(
                    "block rounded-md px-2 py-1 text-[13px] text-[var(--p-text-subdued)] hover:text-[var(--p-text)]",
                    childActive && "font-semibold text-[var(--p-text)]",
                  )}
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

export function AdminSidebar({ handle }: { handle: string }) {
  const base = `/store/${handle}`;
  return (
    <nav className="flex h-full flex-col gap-4 overflow-y-auto px-3 py-3 text-sm">
      <ul className="space-y-0.5">
        {adminNav.map((item) => (
          <NavLink key={item.href} base={base} item={item} />
        ))}
      </ul>
      <div>
        <p className="mb-1 px-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--p-text-subdued)]">Sales channels</p>
        <ul className="space-y-0.5">
          {salesChannels.map((item) => (
            <NavLink key={item.href} base={base} item={item} />
          ))}
        </ul>
      </div>
      <ul className="mt-auto space-y-0.5">
        <NavLink base={base} item={settingsNav} />
      </ul>
    </nav>
  );
}
