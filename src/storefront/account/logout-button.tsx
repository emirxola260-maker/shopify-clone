"use client";

import { useState } from "react";
import { useStorefront } from "@/storefront/context";
import { cn } from "@/lib/utils";
import { logoutCustomerAction } from "./actions";

export function LogoutButton({ className }: { className?: string }) {
  const { href } = useStorefront();
  const [state, setState] = useState<"idle" | "pending" | "failed">("idle");

  const logout = async () => {
    setState("pending");
    try {
      const res = await logoutCustomerAction();
      if (!res.ok) throw new Error(res.error);
    } catch {
      setState("failed");
      return;
    }
    // a full page load clears everything kept from the signed-in session (hidden pages, drafts)
    window.location.assign(href("/"));
  };

  return (
    <button type="button" onClick={logout} disabled={state === "pending"} className={cn(className, "disabled:opacity-60")} title={state === "failed" ? "We couldn't log you out. Try again." : undefined}>
      {state === "pending" ? "Logging out…" : state === "failed" ? "Log out (try again)" : "Log out"}
    </button>
  );
}
