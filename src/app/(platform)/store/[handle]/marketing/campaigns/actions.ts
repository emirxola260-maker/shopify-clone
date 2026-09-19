"use server";

import { headers } from "next/headers";
import * as z from "zod";
import { AuthError, requireStore } from "@/server/session";
import { anonKeyFromHeaders, consume } from "@/server/api/rate-limit";
import {
  CampaignFieldError,
  audiencePreview,
  cancelCampaign,
  createCampaign,
  deleteCampaign,
  duplicateCampaign,
  getCampaign,
  logCampaignTest,
  renderCampaignPreview,
  resumeCampaign,
  scheduleCampaign,
  sendCampaignNow,
  sendCampaignTest,
  unscheduleCampaign,
  updateCampaign,
  type CampaignPreview,
} from "@/server/modules/campaigns";
import { campaignDraftSchema, campaignIdSchema, campaignScheduleSchema } from "@/lib/schemas/campaign";
import { fail, guarded, parseInput, UserError, type ActionResult } from "@/lib/action";
import { searchCampaignCollections, searchCampaignProducts } from "./queries";

/**
 * Marketing › Campaigns mutations.
 *
 * Every write re-checks `marketing: ["write"]` on the server whatever the page decided to render,
 * and works on the store found from the handle, never on a store id from the client. A Server Action
 * is a POST endpoint: hiding the button is presentation, and the check here is the boundary. The two
 * searches behind the block picker are campaign-owned for exactly that reason: the discounts
 * picker's own actions are gated on `discounts:write` and `products:read`, which a campaigns member
 * has no reason to hold, so borrowing them would either fail or widen this screen's permissions.
 *
 * Every gate names `marketing` and nothing else, deliberately: see the note in _lib/access.ts on why
 * a two-resource gate and a one-resource sidebar entry cannot be kept in agreement. Until Phase 7
 * this file spent `customers:write`, which made editing one customer and mailing every customer the
 * same right.
 *
 * The test send spends a rate window keyed with anonKeyFromHeaders under its own "campaign:"
 * namespace — never "anon:", which /api/storefront/search spends at 600 a minute — on top of the
 * per-address, per-minute count the service enforces.
 */

const TEST_SENDS_PER_ADDRESS_PER_MINUTE = 6;

async function writer(handle: string) {
  try {
    return await requireStore(handle, { marketing: ["write"] });
  } catch (e) {
    if (e instanceof AuthError && e.code === "UNAUTHENTICATED") throw new UserError("Your session has ended. Log in again to save your changes.");
    throw e;
  }
}

/** guarded(), plus the field errors of a refused campaign — the shape the customers actions use. */
async function campaignAction<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  let fieldError: CampaignFieldError | null = null;
  const result = await guarded(async () => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof CampaignFieldError) fieldError = e;
      throw e;
    }
  });
  const fe = fieldError as CampaignFieldError | null;
  if (!result.ok && fe) return fail(fe.message, fe.fieldErrors);
  return result;
}

const query = z
  .string()
  .catch("")
  .transform((s) => s.slice(0, 100));

export async function createCampaignAction(handle: string, raw: unknown): Promise<ActionResult<{ id: string }>> {
  const parsed = parseInput(campaignDraftSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return campaignAction(async () => {
    const { store, session } = await writer(handle);
    return createCampaign(store.id, parsed.data, session.user.id);
  });
}

export async function updateCampaignAction(handle: string, campaignId: unknown, raw: unknown): Promise<ActionResult<{ id: string }>> {
  const id = campaignIdSchema.safeParse(campaignId);
  if (!id.success) return fail("This campaign no longer exists. It may have been deleted.");
  const parsed = parseInput(campaignDraftSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return campaignAction(async () => {
    const { store, session } = await writer(handle);
    return updateCampaign(store.id, id.data, parsed.data, session.user.id);
  });
}

export async function deleteCampaignAction(handle: string, campaignId: unknown): Promise<ActionResult<{ title: string }>> {
  const id = campaignIdSchema.safeParse(campaignId);
  if (!id.success) return fail("This campaign no longer exists. It may have been deleted.");
  return campaignAction(async () => {
    const { store, session } = await writer(handle);
    // the store, not its id: deleting is refused only while the campaign could still be resumed, and
    // whether it could depends on the audience and the featured block, which assertSendable reads
    return deleteCampaign(store, id.data, session.user.id);
  });
}

/**
 * Copy a campaign into a new draft and hand back its id, so the caller can open the editor on it.
 *
 * A write like any other here — it creates a campaign — so it spends `marketing:write` and not the
 * read the screen it is offered on is gated with.
 */
export async function duplicateCampaignAction(handle: string, campaignId: unknown): Promise<ActionResult<{ id: string }>> {
  const id = campaignIdSchema.safeParse(campaignId);
  if (!id.success) return fail("This campaign no longer exists. It may have been deleted.");
  return campaignAction(async () => {
    const { store, session } = await writer(handle);
    return duplicateCampaign(store.id, id.data, session.user.id);
  });
}

export async function sendCampaignNowAction(handle: string, campaignId: unknown): Promise<ActionResult<{ audienceSize: number }>> {
  const id = campaignIdSchema.safeParse(campaignId);
  if (!id.success) return fail("This campaign no longer exists. It may have been deleted.");
  return campaignAction(async () => {
    const { store, session } = await writer(handle);
    return sendCampaignNow(store, id.data, session.user.id);
  });
}

export async function scheduleCampaignAction(handle: string, campaignId: unknown, scheduledAt: unknown): Promise<ActionResult<{ scheduledAt: string }>> {
  const id = campaignIdSchema.safeParse(campaignId);
  if (!id.success) return fail("This campaign no longer exists. It may have been deleted.");
  const parsed = parseInput(campaignScheduleSchema, { scheduledAt });
  if (!parsed.ok) return fail(parsed.fieldErrors.scheduledAt?.[0] ?? parsed.error, parsed.fieldErrors);
  return campaignAction(async () => {
    const { store, session } = await writer(handle);
    const saved = await scheduleCampaign(store, id.data, parsed.data.scheduledAt, session.user.id);
    return { scheduledAt: saved.scheduledAt.toISOString() };
  });
}

/** Take a scheduled campaign off the calendar; it goes back to being a draft, not to CANCELLED. */
export async function unscheduleCampaignAction(handle: string, campaignId: unknown): Promise<ActionResult<{ title: string }>> {
  const id = campaignIdSchema.safeParse(campaignId);
  if (!id.success) return fail("This campaign no longer exists. It may have been deleted.");
  return campaignAction(async () => {
    const { store, session } = await writer(handle);
    return unscheduleCampaign(store.id, id.data, session.user.id);
  });
}

export async function cancelCampaignAction(handle: string, campaignId: unknown): Promise<ActionResult<{ cancelled: number }>> {
  const id = campaignIdSchema.safeParse(campaignId);
  if (!id.success) return fail("This campaign no longer exists. It may have been deleted.");
  return campaignAction(async () => {
    const { store, session } = await writer(handle);
    return cancelCampaign(store.id, id.data, session.user.id);
  });
}

/**
 * Start a stopped campaign again where it stopped. Not a second send: the delivery log it kept is
 * what tells the queue who still has to hear from it.
 */
export async function resumeCampaignAction(handle: string, campaignId: unknown): Promise<ActionResult<{ requeued: number }>> {
  const id = campaignIdSchema.safeParse(campaignId);
  if (!id.success) return fail("This campaign no longer exists. It may have been deleted.");
  return campaignAction(async () => {
    const { store, session } = await writer(handle);
    return resumeCampaign(store, id.data, session.user.id);
  });
}

/** The campaign as a customer would get it, rendered with sample data for the sandboxed iframe. */
export async function previewCampaignAction(handle: string, campaignId: unknown, raw: unknown): Promise<ActionResult<CampaignPreview>> {
  const id = campaignIdSchema.nullish().safeParse(campaignId ?? null);
  const parsed = parseInput(campaignDraftSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return campaignAction(async () => {
    const { store } = await requireStore(handle, { marketing: ["read"] });
    return renderCampaignPreview(store.id, { id: (id.success && id.data) || "preview", ...parsed.data });
  });
}

/** Mail the campaign to the signed-in staff member's own address, never a typed one. */
export async function sendTestCampaignAction(handle: string, campaignId: unknown, raw: unknown): Promise<ActionResult<{ to: string }>> {
  const id = campaignIdSchema.safeParse(campaignId);
  if (!id.success) return fail("Save the campaign before sending a test of it.");
  const parsed = parseInput(campaignDraftSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return campaignAction(async () => {
    const { store, session } = await writer(handle);
    const to = session.user.email;
    if (!to) throw new UserError("Your account has no email address to send a test to");
    const window = await consume(anonKeyFromHeaders(await headers(), `campaign:test:${store.id}`), TEST_SENDS_PER_ADDRESS_PER_MINUTE);
    if (!window.allowed) throw new UserError("Too many test emails just now. Try again in a minute.");
    const campaign = await getCampaign(store.id, id.data);
    if (!campaign) throw new UserError("This campaign no longer exists. It may have been deleted.");
    const sent = await sendCampaignTest(store.id, campaign.id, { id: campaign.id, ...parsed.data }, to);
    await logCampaignTest(store.id, campaign.id, parsed.data.title, to, session.user.id);
    return sent;
  });
}

/** The live recipient count under the audience select: how many this audience reaches right now. */
export async function audienceCountAction(handle: string, audience: unknown, segmentId: unknown): Promise<ActionResult<{ reach: number | null; subscribed: number }>> {
  const parsed = parseInput(z.object({ audience: z.enum(["ALL_SUBSCRIBED", "SEGMENT"]), segmentId: z.string().trim().max(64).nullish().transform((v) => v ?? null) }), { audience, segmentId });
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return campaignAction(async () => {
    const { store } = await requireStore(handle, { marketing: ["read"] });
    return audiencePreview(store, parsed.data);
  });
}

type PickerRow = { id: string; title: string; subtitle: string | null; imageUrl: string | null };

/** Products for the block picker, under this screen's own permission. */
export async function searchProductsForCampaignAction(handle: string, q: string): Promise<ActionResult<PickerRow[]>> {
  return guarded(async () => {
    const { store } = await requireStore(handle, { marketing: ["write"] });
    return searchCampaignProducts(store.id, query.parse(q));
  });
}

/** Collections for the block picker, under this screen's own permission. */
export async function searchCollectionsForCampaignAction(handle: string, q: string): Promise<ActionResult<PickerRow[]>> {
  return guarded(async () => {
    const { store } = await requireStore(handle, { marketing: ["write"] });
    return searchCampaignCollections(store.id, query.parse(q));
  });
}
