"use server";

import { refresh } from "next/cache";
import * as z from "zod";
import { fail, guarded, ok, parseInput, UserError, type ActionResult } from "@/lib/action";
import { reviseReviewSchema } from "@/lib/schemas/reviews";
import { addressInputSchema } from "@/server/modules/orders/core";
import { reviseOwnReview, withdrawOwnReview } from "@/server/modules/reviews";
import {
  createCustomerAddress,
  customerProfileSchema,
  deleteCustomerAddress,
  endCustomerSession,
  getCustomerAccountsSetting,
  getStorefrontCustomer,
  normalizeCustomerAddress,
  recordCustomerLogin,
  setDefaultCustomerAddress,
  storeForRequestHost,
  updateCustomerAddress,
  updateCustomerProfile,
  type LoginOutcome,
} from "@/server/modules/customer-accounts";
// straight from the session module, the way src/storefront/review-actions.ts reaches into it: this
// one is for the login action alone and is deliberately not part of the module's public surface
import { adoptCartOnLogin } from "@/server/modules/customer-accounts/session";

/*
 * Customer account actions. The store always comes from the request host (the customer's session
 * cookie is bound to it) and the customer from that session: nothing identifying is taken from the
 * client, and every action checks both again.
 */

const NOT_HERE = "Customer accounts aren't available on this address.";
const ACCOUNTS_OFF = "This store doesn't offer customer accounts.";
const SIGNED_OUT = "You've been logged out. Log in again to continue.";
/** An id the client sent that is not even shaped like one — the same thing a stale list looks like. */
const REVIEW_GONE = "That review is no longer here.";

const LOGIN_FAILURES: Record<Extract<LoginOutcome, { ok: false }>["reason"], string> = {
  SIGNED_OUT: "We couldn't log you in. Request a new code and try again.",
  CUSTOMER_DISABLED: "This account has been disabled. Contact the store if you need help.",
  ACCOUNTS_DISABLED: ACCOUNTS_OFF,
  UNVERIFIED: "We couldn't confirm your email address. Request a new code and try again.",
};

const idSchema = z.string().trim().min(1).max(64);

async function currentCustomer() {
  const store = await storeForRequestHost();
  if (!store) throw new UserError(NOT_HERE);
  if ((await getCustomerAccountsSetting(store.id)) === "DISABLED") throw new UserError(ACCOUNTS_OFF);
  const customer = await getStorefrontCustomer(store.id);
  if (!customer) {
    // re-render the page signed out: it sends the visitor to the login page
    refresh();
    throw new UserError(SIGNED_OUT);
  }
  return { storeId: store.id, customerId: customer.id };
}

/** Run an account action for the signed-in customer; known failures come back as { ok: false }. */
async function asCustomer<T>(fn: (who: { storeId: string; customerId: string }) => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  const res = await guarded(async () => fn(await currentCustomer()));
  return res.ok ? res.data : res;
}

function parseAddress(input: unknown) {
  const parsed = parseInput(addressInputSchema, input);
  if (!parsed.ok) return parsed;
  const normalized = normalizeCustomerAddress(parsed.data);
  return normalized.ok ? normalized : { ok: false as const, error: "Please fix the highlighted fields.", fieldErrors: normalized.fieldErrors };
}

/**
 * After a successful code sign-in: link this store's customer to the session, record the login, and
 * bring their cart with them.
 *
 * The cart step goes here rather than inside `recordCustomerLogin` because that is also reached from
 * a page render, and a render may neither move stock nor cancel a payment. It runs only once the
 * login is good, before the `refresh()`, so the page that re-renders already shows the merged cart.
 */
export async function completeCustomerLogin(): Promise<ActionResult<void>> {
  const store = await storeForRequestHost();
  if (!store) return fail(NOT_HERE);
  const outcome = await recordCustomerLogin(store.id);
  if (outcome.ok) await adoptCartOnLogin(store.id, outcome.customer);
  refresh();
  return outcome.ok ? ok(undefined) : fail(LOGIN_FAILURES[outcome.reason]);
}

export async function logoutCustomerAction(): Promise<ActionResult<void>> {
  // only ever end sessions on a storefront host (the platform host's session is a staff login)
  if (!(await storeForRequestHost())) return fail(NOT_HERE);
  // the cart goes with the session: this is the one caller that asked for it, and the only one
  // allowed to move money while doing it (see endCustomerSession)
  await endCustomerSession({ unlinkCart: true });
  refresh();
  return ok(undefined);
}

export async function createAddressAction(input: unknown, makeDefault: unknown): Promise<ActionResult<{ id: string }>> {
  return asCustomer(async ({ storeId, customerId }) => {
    const address = parseAddress(input);
    if (!address.ok) return address;
    const id = await createCustomerAddress(storeId, customerId, address.data, makeDefault === true);
    refresh();
    return ok({ id });
  });
}

export async function updateAddressAction(addressId: unknown, input: unknown, makeDefault: unknown): Promise<ActionResult<void>> {
  return asCustomer(async ({ storeId, customerId }) => {
    const id = idSchema.safeParse(addressId);
    if (!id.success) return fail("This address no longer exists.");
    const address = parseAddress(input);
    if (!address.ok) return address;
    await updateCustomerAddress(storeId, customerId, id.data, address.data, makeDefault === true);
    refresh();
    return ok(undefined);
  });
}

export async function deleteAddressAction(addressId: unknown): Promise<ActionResult<void>> {
  return asCustomer(async ({ storeId, customerId }) => {
    const id = idSchema.safeParse(addressId);
    if (!id.success) return fail("This address no longer exists.");
    await deleteCustomerAddress(storeId, customerId, id.data);
    refresh();
    return ok(undefined);
  });
}

export async function setDefaultAddressAction(addressId: unknown): Promise<ActionResult<void>> {
  return asCustomer(async ({ storeId, customerId }) => {
    const id = idSchema.safeParse(addressId);
    if (!id.success) return fail("This address no longer exists.");
    await setDefaultCustomerAddress(storeId, customerId, id.data);
    refresh();
    return ok(undefined);
  });
}

export async function updateProfileAction(input: unknown): Promise<ActionResult<void>> {
  return asCustomer(async ({ storeId, customerId }) => {
    const profile = parseInput(customerProfileSchema, input);
    if (!profile.ok) return profile;
    await updateCustomerProfile(storeId, customerId, profile.data);
    refresh();
    return ok(undefined);
  });
}

/*
 * The two writes behind Account › Reviews. Both take a review id from the client and neither trusts
 * it for anything: `asCustomer` resolves the store from the request host and the customer from the
 * session, and the service matches the row on `(id, storeId, customerId)` — so an id belonging to
 * another customer, to a guest, or to another store is a sentence and not a write. There is no
 * "review someone else's" path to get wrong here, because there is no path that takes a customer id.
 */

export async function reviseReviewAction(reviewId: unknown, input: unknown): Promise<ActionResult<void>> {
  return asCustomer(async ({ storeId, customerId }) => {
    const id = idSchema.safeParse(reviewId);
    if (!id.success) return fail(REVIEW_GONE);
    const revision = parseInput(reviseReviewSchema, input);
    if (!revision.ok) return revision;
    await reviseOwnReview(storeId, customerId, id.data, revision.data);
    refresh();
    return ok(undefined);
  });
}

export async function withdrawReviewAction(reviewId: unknown): Promise<ActionResult<void>> {
  return asCustomer(async ({ storeId, customerId }) => {
    const id = idSchema.safeParse(reviewId);
    if (!id.success) return fail(REVIEW_GONE);
    await withdrawOwnReview(storeId, customerId, id.data);
    refresh();
    return ok(undefined);
  });
}
