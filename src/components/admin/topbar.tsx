"use client";

import { PLATFORM_NAME } from "@/lib/brand";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell, Check, ChevronDown, ExternalLink, LogOut, Search, ShoppingBag } from "lucide-react";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";

export type StoreSwitcherItem = { id: string; name: string; handle: string };

export function AdminTopbar({
  current,
  stores,
  user,
  storefrontUrl,
}: {
  current: StoreSwitcherItem;
  stores: StoreSwitcherItem[];
  user: { name: string; email: string };
  storefrontUrl: string;
}) {
  const router = useRouter();
  const initials = user.name
    .split(" ")
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <header className="flex h-14 items-center gap-3 bg-[var(--p-topbar-bg)] px-3 text-white">
      <Link href="/stores" className="flex items-center gap-2 pr-2">
        <span className="grid size-8 place-items-center rounded-lg bg-white/10">
          <ShoppingBag className="size-4" />
        </span>
        <span className="hidden text-sm font-semibold sm:inline">{PLATFORM_NAME}</span>
      </Link>

      <div className="mx-auto flex w-full max-w-xl items-center">
        <button
          type="button"
          className="flex h-8 w-full items-center gap-2 rounded-lg bg-white/10 px-3 text-left text-[13px] text-white/70 hover:bg-white/15"
          onClick={() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }))}
        >
          <Search className="size-4" />
          <span>Search</span>
          <kbd className="ml-auto hidden rounded border border-white/20 px-1 text-[10px] sm:inline">⌘K</kbd>
        </button>
      </div>

      <Button variant="ghost" size="icon" className="text-white hover:bg-white/10 hover:text-white" aria-label="Notifications">
        <Bell className="size-4" />
      </Button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="flex h-8 items-center gap-2 rounded-lg bg-white/10 pl-1 pr-2 text-[13px] hover:bg-white/15">
            <span className="grid size-6 place-items-center rounded-md bg-emerald-400 text-[11px] font-bold uppercase text-black">{current.name.slice(0, 2)}</span>
            <span className="hidden max-w-32 truncate sm:inline">{current.name}</span>
            <ChevronDown className="size-3.5 opacity-70" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel className="text-xs text-[var(--p-text-subdued)]">Stores</DropdownMenuLabel>
          {stores.map((s) => (
            <DropdownMenuItem key={s.id} onClick={() => router.push(`/store/${s.handle}`)}>
              <span className="truncate">{s.name}</span>
              {s.id === current.id && <Check className="ml-auto size-4" />}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem onClick={() => router.push("/stores/new")}>Create store</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <a href={storefrontUrl} target="_blank" rel="noreferrer">
              <ExternalLink className="size-4" /> View storefront
            </a>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="flex items-center gap-2">
            <Avatar className="size-7">
              <AvatarFallback className="text-[11px]">{initials}</AvatarFallback>
            </Avatar>
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{user.name}</span>
              <span className="block truncate text-xs font-normal text-[var(--p-text-subdued)]">{user.email}</span>
            </span>
          </DropdownMenuLabel>
          <DropdownMenuItem
            onClick={async () => {
              await authClient.signOut();
              router.push("/login");
              router.refresh();
            }}
          >
            <LogOut className="size-4" /> Log out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}
