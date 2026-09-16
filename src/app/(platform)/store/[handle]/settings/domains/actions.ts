"use server";

import * as z from "zod";
import { AuthError, requireStore } from "@/server/session";
import { addDomain, removeDomain, setPrimaryDomain, setRedirectToPrimary, verifyDomain } from "@/server/modules/domains";
import { domainHostSchema } from "@/lib/schemas/domain";
import { fail, guarded, UserError, type ActionResult } from "@/lib/action";

/** Settings › Domains. Connecting a domain changes where a store answers, so it needs settings:write. */

const idSchema = z.string().trim().min(1).max(64);

async function domainWriter(handle: string) {
  try {
    return await requireStore(handle, { settings: ["write"] });
  } catch (e) {
    if (e instanceof AuthError && e.code === "UNAUTHENTICATED") throw new UserError("Your session has ended. Log in again to make this change.");
    throw e;
  }
}

export async function addDomainAction(handle: string, rawHost: unknown): Promise<ActionResult<{ id: string; host: string }>> {
  const host = domainHostSchema.safeParse(rawHost);
  if (!host.success) return fail(host.error.issues[0]?.message ?? "Enter a domain", { host: [host.error.issues[0]?.message ?? "Enter a domain"] });
  return guarded(async () => {
    const { store, session } = await domainWriter(handle);
    const domain = await addDomain(store.id, host.data, { id: session.user.id, name: session.user.name });
    return { id: domain.id, host: domain.host };
  });
}

export async function verifyDomainAction(handle: string, id: unknown): Promise<ActionResult<{ verified: boolean; note: string | null }>> {
  const domainId = idSchema.safeParse(id);
  if (!domainId.success) return fail("Domain not found");
  return guarded(async () => {
    const { store, session } = await domainWriter(handle);
    const result = await verifyDomain(store.id, domainId.data, { id: session.user.id, name: session.user.name });
    return { verified: result.verified, note: result.note };
  });
}

export async function setPrimaryDomainAction(handle: string, id: unknown): Promise<ActionResult<void>> {
  const domainId = idSchema.safeParse(id);
  if (!domainId.success) return fail("Domain not found");
  return guarded(async () => {
    const { store, session } = await domainWriter(handle);
    await setPrimaryDomain(store.id, domainId.data, { id: session.user.id, name: session.user.name });
  });
}

export async function setRedirectToPrimaryAction(handle: string, id: unknown, redirect: unknown): Promise<ActionResult<void>> {
  const domainId = idSchema.safeParse(id);
  const flag = z.boolean().safeParse(redirect);
  if (!domainId.success || !flag.success) return fail("Domain not found");
  return guarded(async () => {
    const { store } = await domainWriter(handle);
    await setRedirectToPrimary(store.id, domainId.data, flag.data);
  });
}

export async function removeDomainAction(handle: string, id: unknown): Promise<ActionResult<{ host: string }>> {
  const domainId = idSchema.safeParse(id);
  if (!domainId.success) return fail("Domain not found");
  return guarded(async () => {
    const { store, session } = await domainWriter(handle);
    return removeDomain(store.id, domainId.data, { id: session.user.id, name: session.user.name });
  });
}
