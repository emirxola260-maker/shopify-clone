"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import {
  addFulfillmentEvent,
  addTimelineComment,
  cancelFulfillment,
  cancelInputSchema,
  cancelOrder,
  capturePayment,
  holdFulfillmentOrder,
  markAsPaid,
  moveFulfillmentOrder,
  releaseFulfillmentHold,
  updateOrderNote,
  updateOrderTags,
  updateTracking,
} from "@/server/modules/orders/operations";
import { MANUAL_FULFILLMENT_HOLD_REASONS } from "@/lib/commerce/order-status";
import { fail, parseInput, type ActionResult } from "@/lib/action";
import { TRACKING_URL_ERROR, isTrackingUrl } from "../_lib/carriers";
import { orderAction } from "../_lib/order-action";

/*
 * Order page mutations. Every action re-checks the store membership and permission on the
 * server (never trusting the client), validates its input with zod, and calls the orders
 * service with the store id and the acting staff member. Archiving uses setOrdersArchivedAction
 * from the orders index actions.
 */

const idSchema = z.string().trim().min(1).max(64);

function badId<T>(): ActionResult<T> {
  return fail("Order not found");
}

/**
 * What the merchant typed into "Mark as paid": whole minor units above zero, or null for the whole
 * outstanding balance. How much of the balance it may be is the service's to say — it re-reads the
 * order under its own lock, and this side of the wire cannot know what is still owed.
 */
const paymentAmountSchema = z.number().int().positive().nullable();

export async function markAsPaidAction(handle: string, orderId: string, rawAmount: unknown = null): Promise<ActionResult<string>> {
  const id = idSchema.safeParse(orderId);
  if (!id.success) return badId();
  const amount = paymentAmountSchema.safeParse(rawAmount ?? null);
  if (!amount.success) return fail("Enter the amount you received");
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    return markAsPaid(store.id, id.data, session.user.id, amount.data);
  });
}

export async function capturePaymentAction(handle: string, orderId: string): Promise<ActionResult<string>> {
  const id = idSchema.safeParse(orderId);
  if (!id.success) return badId();
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    return capturePayment(store.id, id.data, null, session.user.id);
  });
}

export async function cancelOrderAction(handle: string, orderId: string, raw: unknown): Promise<ActionResult<string>> {
  const id = idSchema.safeParse(orderId);
  if (!id.success) return badId();
  const parsed = parseInput(cancelInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return orderAction(async () => {
    // refunding money on cancel needs the refund permission on top of write
    const { store, session } = await requireStore(handle, { orders: parsed.data.refund ? ["write", "refund"] : ["write"] });
    return cancelOrder(store.id, id.data, parsed.data, session.user.id);
  });
}

export async function updateNoteAction(handle: string, orderId: string, note: unknown): Promise<ActionResult<void>> {
  const id = idSchema.safeParse(orderId);
  if (!id.success) return badId();
  const parsed = parseInput(z.object({ note: z.string().max(5000, "Notes can be at most 5000 characters") }), { note });
  if (!parsed.ok) return fail(parsed.fieldErrors.note?.[0] ?? parsed.error, parsed.fieldErrors);
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    await updateOrderNote(store.id, id.data, parsed.data.note, session.user.id);
  });
}

export async function updateTagsAction(handle: string, orderId: string, tags: unknown): Promise<ActionResult<void>> {
  const id = idSchema.safeParse(orderId);
  if (!id.success) return badId();
  const parsed = parseInput(z.object({ tags: z.array(z.string().trim().min(1).max(255, "Tags can be at most 255 characters")).max(250, "An order can have at most 250 tags") }), { tags });
  if (!parsed.ok) return fail(Object.values(parsed.fieldErrors)[0]?.[0] ?? parsed.error, parsed.fieldErrors);
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    await updateOrderTags(store.id, id.data, parsed.data.tags, session.user.id);
  });
}

export async function addCommentAction(handle: string, orderId: string, message: unknown): Promise<ActionResult<void>> {
  const id = idSchema.safeParse(orderId);
  if (!id.success) return badId();
  const parsed = parseInput(z.object({ message: z.string().trim().min(1, "Write a comment first").max(2000, "Comments can be at most 2000 characters") }), { message });
  if (!parsed.ok) return fail(parsed.fieldErrors.message?.[0] ?? parsed.error, parsed.fieldErrors);
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    await addTimelineComment(store.id, id.data, parsed.data.message, session.user.id);
  });
}

const trackingSchema = z.object({
  company: z.string().trim().max(100, "Carrier can be at most 100 characters").default(""),
  number: z.string().trim().max(100, "Tracking number can be at most 100 characters").default(""),
  url: z
    .string()
    .trim()
    .max(500)
    .default("")
    .refine((v) => v === "" || isTrackingUrl(v), TRACKING_URL_ERROR),
  notify: z.boolean().default(false),
});

export async function updateTrackingAction(handle: string, fulfillmentId: string, raw: unknown): Promise<ActionResult<string>> {
  const id = idSchema.safeParse(fulfillmentId);
  if (!id.success) return fail("Fulfillment not found");
  const parsed = parseInput(trackingSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  const { company, number, url, notify } = parsed.data;
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    return updateTracking(store.id, id.data, { company: company || null, number: number || null, url: url || null }, notify, session.user.id);
  });
}

const deliveryEventSchema = z.object({
  status: z.enum(["IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED", "PICKED_UP", "ATTEMPTED_DELIVERY", "FAILURE"]),
  /** whether to tell the customer; the dialog only offers it when the order has an email address */
  notify: z.boolean().default(false),
});

export async function addFulfillmentEventAction(handle: string, fulfillmentId: string, raw: unknown): Promise<ActionResult<string>> {
  const id = idSchema.safeParse(fulfillmentId);
  if (!id.success) return fail("Fulfillment not found");
  const parsed = deliveryEventSchema.safeParse(raw);
  if (!parsed.success) return fail("Choose a delivery status");
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    return addFulfillmentEvent(store.id, id.data, parsed.data.status, parsed.data.notify, session.user.id);
  });
}

/**
 * Only the three reasons staff own (MANUAL_FULFILLMENT_HOLD_REASONS): the awaiting-payment and
 * out-of-stock holds are written by the order writer, and the first is released by marking the
 * order as paid rather than from this screen.
 */
const holdSchema = z.object({
  reason: z.enum([...MANUAL_FULFILLMENT_HOLD_REASONS], { error: "Choose a reason for the hold" }),
  notes: z.string().trim().max(500, "Notes can be at most 500 characters").default(""),
});

export async function holdFulfillmentOrderAction(handle: string, fulfillmentOrderId: string, raw: unknown): Promise<ActionResult<string>> {
  const id = idSchema.safeParse(fulfillmentOrderId);
  if (!id.success) return fail("Fulfillment not found");
  const parsed = parseInput(holdSchema, raw);
  if (!parsed.ok) return fail(Object.values(parsed.fieldErrors)[0]?.[0] ?? parsed.error, parsed.fieldErrors);
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    return holdFulfillmentOrder(store.id, id.data, parsed.data.reason, parsed.data.notes || null, session.user.id);
  });
}

export async function releaseFulfillmentHoldAction(handle: string, holdId: string): Promise<ActionResult<string>> {
  const id = idSchema.safeParse(holdId);
  if (!id.success) return fail("Hold not found");
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    return releaseFulfillmentHold(store.id, id.data, session.user.id);
  });
}

/**
 * Re-route one shipment. The location is only checked for shape here — that it belongs to this
 * store, is active, and is not the one the shipment is already at is the service's to decide under
 * its own lock, because this side of the wire cannot know any of it.
 */
export async function moveFulfillmentOrderAction(handle: string, fulfillmentOrderId: string, locationId: unknown): Promise<ActionResult<string>> {
  const id = idSchema.safeParse(fulfillmentOrderId);
  if (!id.success) return fail("Fulfillment not found");
  const target = idSchema.safeParse(locationId);
  if (!target.success) return fail("Choose a location");
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    return moveFulfillmentOrder(store.id, id.data, target.data, session.user.id);
  });
}

export async function cancelFulfillmentAction(handle: string, fulfillmentId: string): Promise<ActionResult<string>> {
  const id = idSchema.safeParse(fulfillmentId);
  if (!id.success) return fail("Fulfillment not found");
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    return cancelFulfillment(store.id, id.data, session.user.id);
  });
}
