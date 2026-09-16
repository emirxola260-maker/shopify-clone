"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import {
  adjustGiftCardBalance,
  adjustGiftCardSchema,
  adminIssueGiftCardSchema,
  createGiftCardProduct,
  editGiftCard,
  editGiftCardSchema,
  giftCardProductSchema,
  issueGiftCardFromAdmin,
  resendGiftCard,
  resendGiftCardSchema,
  searchGiftCardCustomers,
  setGiftCardActive,
  setGiftCardsAccepted,
} from "@/server/modules/gift-cards/admin";
import { customerDisplayName } from "@/lib/customers/format";
import { fail, parseInput, type ActionResult } from "@/lib/action";
import { giftCardAction } from "./_lib/gift-card-action";
import type { IssuedGiftCard, PickerCustomer } from "./_lib/types";

/*
 * Gift cards admin mutations (Products › Gift cards). Every action validates its input with zod,
 * re-checks store membership and its permission on the server (products:write for gift cards and
 * gift card products, settings:write for the store's checkout switch), and calls the gift cards
 * service with the store id, so a card or customer of another store is never found.
 */

const idSchema = z.string().trim().min(1).max(64);

/** The first field message reads better in a toast than the generic "fix the highlighted fields". */
const firstError = (fieldErrors: Record<string, string[]>, fallback: string) => Object.values(fieldErrors)[0]?.[0] ?? fallback;

export async function issueGiftCardAction(handle: string, raw: unknown): Promise<ActionResult<IssuedGiftCard>> {
  const parsed = parseInput(adminIssueGiftCardSchema, raw);
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return giftCardAction(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    return issueGiftCardFromAdmin(store.id, parsed.data, session.user.id);
  });
}

export async function updateGiftCardAction(handle: string, giftCardId: unknown, raw: unknown): Promise<ActionResult<void>> {
  const id = idSchema.safeParse(giftCardId);
  if (!id.success) return fail("Gift card not found");
  const parsed = parseInput(editGiftCardSchema, raw);
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return giftCardAction(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    await editGiftCard(store.id, id.data, parsed.data, session.user.id);
  });
}

export async function setGiftCardActiveAction(handle: string, giftCardId: unknown, active: unknown): Promise<ActionResult<{ changed: boolean }>> {
  const id = idSchema.safeParse(giftCardId);
  if (!id.success) return fail("Gift card not found");
  const flag = z.boolean().safeParse(active);
  if (!flag.success) return fail("Choose whether to activate the gift card");
  return giftCardAction(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    return setGiftCardActive(store.id, id.data, flag.data, session.user.id);
  });
}

export async function adjustGiftCardBalanceAction(handle: string, giftCardId: unknown, raw: unknown): Promise<ActionResult<{ balance: number; currencyCode: string }>> {
  const id = idSchema.safeParse(giftCardId);
  if (!id.success) return fail("Gift card not found");
  const parsed = parseInput(adjustGiftCardSchema, raw);
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return giftCardAction(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    return adjustGiftCardBalance(store.id, id.data, parsed.data, session.user.id);
  });
}

export async function resendGiftCardAction(handle: string, giftCardId: unknown, raw: unknown): Promise<ActionResult<{ to: string }>> {
  const id = idSchema.safeParse(giftCardId);
  if (!id.success) return fail("Gift card not found");
  const parsed = parseInput(resendGiftCardSchema, raw);
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return giftCardAction(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    return resendGiftCard(store.id, id.data, parsed.data.to, session.user.id);
  });
}

export async function createGiftCardProductAction(handle: string, raw: unknown): Promise<ActionResult<{ id: string; handle: string }>> {
  const parsed = parseInput(giftCardProductSchema, raw);
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return giftCardAction(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    return createGiftCardProduct(store.id, parsed.data, session.user.id);
  });
}

export async function setGiftCardsAcceptedAction(handle: string, accepted: unknown): Promise<ActionResult<{ accepted: boolean }>> {
  const flag = z.boolean().safeParse(accepted);
  if (!flag.success) return fail("Choose whether to accept gift cards");
  return giftCardAction(async () => {
    // a store-wide checkout setting, like the other checkout settings
    const { store, session } = await requireStore(handle, { settings: ["write"] });
    await setGiftCardsAccepted(store.id, flag.data, session.user.id);
    return { accepted: flag.data };
  });
}

/** Customer picker of the issue form and the card page (customer details need customers:read too). */
export async function searchGiftCardCustomersAction(handle: string, q: unknown): Promise<ActionResult<PickerCustomer[]>> {
  const term = z.string().max(200).catch("").parse(q);
  return giftCardAction(async () => {
    const { store } = await requireStore(handle, { products: ["write"], customers: ["read"] });
    const rows = await searchGiftCardCustomers(store.id, term);
    return rows.map((c) => ({ id: c.id, name: customerDisplayName(c), email: c.email }));
  });
}
