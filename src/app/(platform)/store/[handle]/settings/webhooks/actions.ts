"use server";

import * as z from "zod";
import { AuthError, requireStore } from "@/server/session";
import {
  createSubscription,
  deleteSubscription,
  retryDelivery,
  rotateSecret,
  sendTestWebhook,
  setSubscriptionEnabled,
  updateSubscription,
} from "@/server/modules/webhooks";
import { webhookIdSchema, webhookSubscriptionSchema, webhookUpdateSchema } from "@/lib/schemas/webhooks";
import { fail, guarded, parseInput, UserError, type ActionResult } from "@/lib/action";

/**
 * Settings › Webhooks. Every action re-checks settings:write on the server: an endpoint streams
 * this store's orders and customers to an address of the merchant's choosing, so it is a real
 * data-exfiltration path and the Event row each one writes is its audit trail.
 */

async function webhookWriter(handle: string) {
  try {
    return await requireStore(handle, { settings: ["write"] });
  } catch (e) {
    if (e instanceof AuthError && e.code === "UNAUTHENTICATED") throw new UserError("Your session has ended. Log in again to make this change.");
    throw e;
  }
}

export async function createWebhookAction(handle: string, raw: unknown): Promise<ActionResult<{ id: string; secret: string }>> {
  const parsed = parseInput(webhookSubscriptionSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store, session } = await webhookWriter(handle);
    const { subscription, secret } = await createSubscription(store.id, parsed.data, { id: session.user.id, name: session.user.name });
    return { id: subscription.id, secret };
  });
}

export async function updateWebhookAction(handle: string, id: unknown, raw: unknown): Promise<ActionResult<void>> {
  const webhookId = webhookIdSchema.safeParse(id);
  if (!webhookId.success) return fail("Endpoint not found");
  const parsed = parseInput(webhookUpdateSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store, session } = await webhookWriter(handle);
    await updateSubscription(store.id, webhookId.data, parsed.data, { id: session.user.id, name: session.user.name });
  });
}

export async function setWebhookEnabledAction(handle: string, id: unknown, enabled: unknown): Promise<ActionResult<void>> {
  const webhookId = webhookIdSchema.safeParse(id);
  const flag = z.boolean().safeParse(enabled);
  if (!webhookId.success || !flag.success) return fail("Endpoint not found");
  return guarded(async () => {
    const { store, session } = await webhookWriter(handle);
    await setSubscriptionEnabled(store.id, webhookId.data, flag.data, { id: session.user.id, name: session.user.name });
  });
}

/** One of the two actions that ever hand back a plaintext secret. */
export async function rotateWebhookSecretAction(handle: string, id: unknown): Promise<ActionResult<{ secret: string }>> {
  const webhookId = webhookIdSchema.safeParse(id);
  if (!webhookId.success) return fail("Endpoint not found");
  return guarded(async () => {
    const { store, session } = await webhookWriter(handle);
    const { secret } = await rotateSecret(store.id, webhookId.data, { id: session.user.id, name: session.user.name });
    return { secret };
  });
}

export async function deleteWebhookAction(handle: string, id: unknown): Promise<ActionResult<{ uri: string }>> {
  const webhookId = webhookIdSchema.safeParse(id);
  if (!webhookId.success) return fail("Endpoint not found");
  return guarded(async () => {
    const { store, session } = await webhookWriter(handle);
    return deleteSubscription(store.id, webhookId.data, { id: session.user.id, name: session.user.name });
  });
}

export async function sendTestWebhookAction(handle: string, id: unknown): Promise<ActionResult<{ deliveryId: string }>> {
  const webhookId = webhookIdSchema.safeParse(id);
  if (!webhookId.success) return fail("Endpoint not found");
  return guarded(async () => {
    const { store } = await webhookWriter(handle);
    return sendTestWebhook(store.id, webhookId.data);
  });
}

export async function retryDeliveryAction(handle: string, id: unknown): Promise<ActionResult<void>> {
  const deliveryId = webhookIdSchema.safeParse(id);
  if (!deliveryId.success) return fail("Delivery not found");
  return guarded(async () => {
    const { store } = await webhookWriter(handle);
    await retryDelivery(store.id, deliveryId.data);
  });
}
