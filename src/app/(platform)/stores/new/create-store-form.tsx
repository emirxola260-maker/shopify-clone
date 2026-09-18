"use client";

import { useActionState, useState } from "react";
import { toHandle } from "@/lib/handle";
import { createStoreAction } from "./actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * The last place that resolves a root domain outside src/lib/hosts.ts, and deliberately so: this is
 * a client component, so it can only read the NEXT_PUBLIC_ copy, while `ROOT_DOMAIN` there prefers
 * the server-only `ROOT_DOMAIN` — importing it would render one value on the server and another in
 * the browser whenever the two differ, which is a hydration mismatch, not a fix. The fallback is
 * only ever reached in development, and it now matches .env.example (it said localhost:3000, which
 * nothing has listened on since Phase 0).
 */
const rootDomain = process.env.NEXT_PUBLIC_ROOT_DOMAIN ?? "localhost:3210";

export function CreateStoreForm() {
  const [state, action, pending] = useActionState(createStoreAction, null);
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const effectiveHandle = handle || toHandle(name);
  const fe = state && !state.ok ? state.fieldErrors ?? {} : {};

  return (
    <form action={action} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="name">Store name</Label>
        <Input id="name" name="name" value={name} onChange={(e) => setName(e.target.value)} required placeholder="Olive's Store" />
        {fe.name && <p className="text-xs text-[var(--p-critical)]">{fe.name[0]}</p>}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="handle">Store address</Label>
        <div className="flex items-center gap-1">
          <Input id="handle" name="handle" value={handle} onChange={(e) => setHandle(toHandle(e.target.value))} placeholder={toHandle(name) || "my-store"} />
          <span className="whitespace-nowrap text-sm text-[var(--p-text-subdued)]">.{rootDomain}</span>
        </div>
        <p className="text-xs text-[var(--p-text-subdued)]">
          Your storefront will be at <b>{effectiveHandle || "my-store"}.{rootDomain}</b>. Custom domains can be added later.
        </p>
        {fe.handle && <p className="text-xs text-[var(--p-critical)]">{fe.handle[0]}</p>}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="currencyCode">Currency</Label>
          <Input id="currencyCode" name="currencyCode" defaultValue="USD" maxLength={3} className="uppercase" required />
          {fe.currencyCode && <p className="text-xs text-[var(--p-critical)]">{fe.currencyCode[0]}</p>}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="countryCode">Country</Label>
          <Input id="countryCode" name="countryCode" defaultValue="US" maxLength={2} className="uppercase" required />
          {fe.countryCode && <p className="text-xs text-[var(--p-critical)]">{fe.countryCode[0]}</p>}
        </div>
      </div>
      <input type="hidden" name="ianaTimezone" value={Intl.DateTimeFormat().resolvedOptions().timeZone} />
      {state && !state.ok && !state.fieldErrors && <p className="text-sm text-[var(--p-critical)]">{state.error}</p>}
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Creating store…" : "Create store"}
      </Button>
    </form>
  );
}
