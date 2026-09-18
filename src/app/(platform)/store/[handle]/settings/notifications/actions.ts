"use server";

import * as z from "zod";
import { AuthError, requireStore } from "@/server/session";
import { NotificationFieldError, removeEmailSuppression, renderNotificationPreview, revertNotificationTemplate, saveNotificationTemplate, sendTestNotification } from "@/server/modules/notifications";
import { kindFromSlug } from "@/server/modules/notifications/catalog";
import { notificationDraftSchema, saveNotificationSchema } from "@/server/modules/notifications/validation";
import { fail, guarded, parseInput, UserError, type ActionResult } from "@/lib/action";

/*
 * Settings › Notifications mutations. Every action re-checks store membership and settings:write on
 * the server (reads need settings:read), validates its input with zod and the shared placeholder
 * rules, and works on the store found from the handle, never on a store id from the client.
 */

async function writer(handle: string) {
  try {
    return await requireStore(handle, { settings: ["write"] });
  } catch (e) {
    if (e instanceof AuthError && e.code === "UNAUTHENTICATED") throw new UserError("Your session has ended. Log in again to save your changes.");
    throw e;
  }
}

/** guarded(), plus the field errors of a refused template. */
async function notificationAction<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  let fieldError: NotificationFieldError | null = null;
  const result = await guarded(async () => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof NotificationFieldError) fieldError = e;
      throw e;
    }
  });
  const fe = fieldError as NotificationFieldError | null;
  if (!result.ok && fe) return fail(fe.message, fe.fieldErrors);
  return result;
}

export async function saveNotificationAction(handle: string, raw: unknown): Promise<ActionResult<{ enabled: boolean; customized: boolean }>> {
  const parsed = parseInput(saveNotificationSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return notificationAction(async () => {
    const { store, session } = await writer(handle);
    const saved = await saveNotificationTemplate(store.id, parsed.data, { id: session.user.id, name: session.user.name });
    return { enabled: saved.enabled, customized: Boolean(saved.subject || saved.body) };
  });
}

export async function revertNotificationAction(handle: string, slug: unknown): Promise<ActionResult<{ reverted: boolean }>> {
  const kind = kindFromSlug(z.string().max(64).catch("").parse(slug));
  if (!kind) return fail("Unknown notification");
  return notificationAction(async () => {
    const { store, session } = await writer(handle);
    return revertNotificationTemplate(store.id, kind, { id: session.user.id, name: session.user.name });
  });
}

/** The email as it would be sent, rendered with sample data (shown in a sandboxed iframe). */
export async function previewNotificationAction(handle: string, slug: unknown, raw: unknown): Promise<ActionResult<{ subject: string; html: string; to: string }>> {
  const kind = kindFromSlug(z.string().max(64).catch("").parse(slug));
  if (!kind) return fail("Unknown notification");
  const parsed = parseInput(notificationDraftSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return notificationAction(async () => {
    const { store } = await requireStore(handle, { settings: ["read"] });
    const { subject, html, to } = await renderNotificationPreview(store.id, kind, parsed.data);
    return { subject, html, to };
  });
}

/**
 * Take one address off the store's suppression list.
 *
 * Keyed on the address rather than on a customer, because the addresses that matter most here are
 * the ones no customer row holds: the staff notification address that started bouncing, a draft
 * invoice sent to somebody who never bought anything. The customer page has its own control for the
 * customers it knows; this is the only way back for everyone else.
 */
export async function allowEmailAgainAction(handle: string, email: unknown): Promise<ActionResult<{ removed: boolean; email: string | null }>> {
  const parsed = z.string().trim().min(3).max(320).safeParse(email);
  if (!parsed.success) return fail("That is not an address on this list");
  return notificationAction(async () => {
    const { store, session } = await writer(handle);
    return removeEmailSuppression(store.id, parsed.data, { id: session.user.id, name: session.user.name });
  });
}

/** Send the sample to the signed-in staff member (their own address, never a typed one). */
export async function sendTestNotificationAction(handle: string, slug: unknown, raw: unknown): Promise<ActionResult<{ to: string }>> {
  const kind = kindFromSlug(z.string().max(64).catch("").parse(slug));
  if (!kind) return fail("Unknown notification");
  const parsed = parseInput(notificationDraftSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return notificationAction(async () => {
    const { store, session } = await writer(handle);
    const to = session.user.email;
    if (!to) throw new UserError("Your account has no email address to send a test to");
    await sendTestNotification(store.id, kind, parsed.data, to);
    return { to };
  });
}
