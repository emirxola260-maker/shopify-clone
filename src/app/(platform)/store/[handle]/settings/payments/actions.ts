"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { deleteProvider, listPaymentProviders, manualProviderSchema, saveManualProvider, setStripeProvider } from "@/server/modules/payments/providers";
import { fail, guarded, parseInput, UserError, type ActionResult } from "@/lib/action";

const providerIdSchema = z.string().trim().min(1).max(64);
const stripeSettingsSchema = z.object({
  enabled: z.boolean(),
  captureMethod: z.enum(["AUTOMATIC", "MANUAL"]),
});

/** Client-supplied ids are untrusted: reject anything that isn't a plain id string. */
function parseProviderId(raw: unknown): string {
  const parsed = providerIdSchema.safeParse(raw);
  if (!parsed.success) throw new UserError("Payment method not found");
  return parsed.data;
}

/** Load a manual payment method, scoped to the store (Stripe rows can't be edited from here). */
async function findManualMethod(storeId: string, providerId: string) {
  const { providers } = await listPaymentProviders(storeId);
  const provider = providers.find((p) => p.id === providerId && p.kind === "MANUAL");
  if (!provider) throw new UserError("Payment method not found");
  return provider;
}

export async function saveManualMethodAction(handle: string, providerId: string | null, raw: unknown): Promise<ActionResult<{ id: string }>> {
  const parsed = parseInput(manualProviderSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    // the service only updates a MANUAL row that belongs to this store
    const provider = await saveManualProvider(store.id, providerId === null ? null : parseProviderId(providerId), parsed.data);
    return { id: provider.id };
  });
}

export async function setManualMethodEnabledAction(handle: string, providerId: string, enabled: boolean): Promise<ActionResult<void>> {
  const parsed = parseInput(z.boolean(), enabled);
  if (!parsed.ok) return fail(parsed.error);
  return guarded(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    const provider = await findManualMethod(store.id, parseProviderId(providerId));
    await saveManualProvider(store.id, provider.id, {
      name: provider.name,
      instructions: provider.instructions,
      additionalDetails: provider.additionalDetails,
      enabled: parsed.data,
    });
  });
}

export async function deleteManualMethodAction(handle: string, providerId: string): Promise<ActionResult<void>> {
  return guarded(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    const provider = await findManualMethod(store.id, parseProviderId(providerId));
    await deleteProvider(store.id, provider.id);
  });
}

export async function saveStripeSettingsAction(handle: string, raw: unknown): Promise<ActionResult<void>> {
  const parsed = parseInput(stripeSettingsSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    await setStripeProvider(store.id, parsed.data);
  });
}
