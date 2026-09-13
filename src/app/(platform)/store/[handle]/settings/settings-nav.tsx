"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { settingsSections } from "@/components/admin/nav";
import { cn } from "@/lib/utils";

export function SettingsNav({ handle }: { handle: string }) {
  const pathname = usePathname();
  const base = `/store/${handle}/settings`;
  return (
    <nav aria-label="Settings" className="md:sticky md:top-4 md:self-start">
      <p className="mb-2 px-2 text-sm font-semibold">Settings</p>
      <ul className="space-y-0.5">
        {settingsSections.map((s) => {
          const href = `${base}${s.href}`;
          const active = s.href === "" ? pathname === base : pathname === href || pathname.startsWith(`${href}/`);
          return (
            <li key={s.href}>
              <Link href={href} className={cn("block rounded-lg px-2 py-1.5 text-[13px] text-[var(--p-text-subdued)] hover:bg-[var(--p-surface-hover)] hover:text-[var(--p-text)]", active && "bg-white font-medium text-[var(--p-text)] shadow-[var(--p-shadow-card)]")}>
                {s.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
