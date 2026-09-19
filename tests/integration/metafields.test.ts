import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Metafield *values* on the three owner types that had a definition page and nowhere to fill one
 * in: the shop itself, a location and a draft order. No service was written for them — the value
 * services are generic over the owner type and `ownerExists` already answered for all three — so
 * this file is the pin that says so, against the real database, before three admin pages start
 * relying on it.
 *
 * What it asserts, and why each one is here rather than assumed:
 *
 *  - a value set on each of the three comes back on the next read, with the owner keeping its own
 *    values (SHOP's owner id is the *store* id, which is the one owner id in the app that is not a
 *    row of its own table);
 *  - `ownerExists` refuses another store's location and refuses a made-up id for SHOP, because
 *    metafield owners are polymorphic — there is no foreign key to stop a write against an id from
 *    the wrong store, only that function;
 *  - a definition with no value yet reads back as `value: null` with its definition attached, which
 *    is what makes the card draw an empty input instead of nothing at all.
 *
 * Its own file, named for the item: the existing metafield cases live in `products.test.ts`
 * (deletion with the owner) and are held by nobody this wave, but they are about a different rule.
 */

import { db } from "@/server/db";
import { createDefinition } from "@/server/modules/metafields/definitions";
import { getOwnerMetafields, setOwnerMetafields } from "@/server/modules/metafields/values";
import { ownerExists } from "@/server/modules/metafields/owners";
import { loadMetafieldCard } from "@/server/modules/metafields/card";
import { saveDraftOrder } from "@/server/modules/draft-orders";
import { definitionInputSchema } from "@/lib/metafields/schemas";
import type { OwnerType } from "@/lib/metafields/owners";
import { createTestStore } from "../support/fixtures";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
/** A second store, for the cross-store refusals. */
let other: Awaited<ReturnType<typeof createTestStore>>;
let draftId = "";

const storeId = () => ctx.store.id;

beforeAll(async () => {
  ctx = await createTestStore("Custom data owners");
  other = await createTestStore("Somebody else");
  const draft = await saveDraftOrder(storeId(), null, { lines: [{ custom: true, title: "Bespoke frame", price: 4500, quantity: 1, taxable: false, requiresShipping: false }], email: "framed@example.com" }, null);
  draftId = draft.id;
});

afterAll(async () => {
  await ctx.cleanup();
  await other.cleanup();
});

let defined = 0;

/** A definition of its own per case, so no two cases race on the same namespace.key. */
async function defineOn(ownerType: OwnerType, over: Partial<{ name: string; type: string }> = {}) {
  const key = `note_${(defined += 1)}`;
  await createDefinition(
    storeId(),
    ownerType,
    definitionInputSchema.parse({ name: over.name ?? `Note ${defined}`, namespace: "custom", key, type: over.type ?? "single_line_text_field" }),
  );
  return key;
}

const valueOf = async (ownerType: OwnerType, ownerId: string, key: string) => (await getOwnerMetafields(storeId(), ownerType, ownerId)).find((f) => f.key === key) ?? null;

describe("custom data on the shop, a location and a draft order", () => {
  it("round-trips a value on the shop, whose owner id is the store's own id", async () => {
    const key = await defineOn("SHOP");
    const saved = await setOwnerMetafields(storeId(), "SHOP", storeId(), [{ namespace: "custom", key, value: "Founded in 1994" }]);

    expect(saved).toEqual({ changed: 1, values: { [`custom.${key}`]: "Founded in 1994" } });
    expect(await valueOf("SHOP", storeId(), key)).toMatchObject({ namespace: "custom", key, type: "single_line_text_field", value: "Founded in 1994" });
    // stored against the store id and no other owner type
    expect(await db.metafield.count({ where: { storeId: storeId(), ownerType: "SHOP", ownerId: storeId(), key } })).toBe(1);

    // and clearing it removes the row rather than storing an empty string
    expect(await setOwnerMetafields(storeId(), "SHOP", storeId(), [{ namespace: "custom", key, value: "" }])).toEqual({ changed: 1, values: { [`custom.${key}`]: null } });
    expect(await db.metafield.count({ where: { storeId: storeId(), ownerType: "SHOP", ownerId: storeId(), key } })).toBe(0);
  });

  it("round-trips a value on a location, and keeps two locations apart", async () => {
    const second = await db.location.create({ data: { storeId: storeId(), name: "Annex", countryCode: "US" }, select: { id: true } });
    const key = await defineOn("LOCATION", { name: "Pickup notes" });

    await setOwnerMetafields(storeId(), "LOCATION", ctx.location.id, [{ namespace: "custom", key, value: "Ring the bell" }]);
    await setOwnerMetafields(storeId(), "LOCATION", second.id, [{ namespace: "custom", key, value: "Loading bay at the back" }]);

    expect((await valueOf("LOCATION", ctx.location.id, key))?.value).toBe("Ring the bell");
    expect((await valueOf("LOCATION", second.id, key))?.value).toBe("Loading bay at the back");
  });

  it("round-trips a value on a draft order", async () => {
    const key = await defineOn("DRAFTORDER", { name: "Purchase order number" });
    await setOwnerMetafields(storeId(), "DRAFTORDER", draftId, [{ namespace: "custom", key, value: "PO-4471" }]);

    expect((await valueOf("DRAFTORDER", draftId, key))?.value).toBe("PO-4471");
    // the draft is the owner: the order it may become later carries its own
    expect(await db.metafield.count({ where: { storeId: storeId(), ownerType: "ORDER", key } })).toBe(0);
  });

  it("still takes custom data on a completed draft, whose contents are frozen", async () => {
    const line = { custom: true as const, title: "Framed print", price: 9900, quantity: 1, taxable: false, requiresShipping: false };
    const draft = await saveDraftOrder(storeId(), null, { lines: [line], email: "filed@example.com" }, null);
    await db.draftOrder.update({ where: { id: draft.id }, data: { status: "COMPLETED", completedAt: new Date() } });
    const key = await defineOn("DRAFTORDER", { name: "Filed under" });

    // what the draft is made of is closed once it has been completed…
    await expect(saveDraftOrder(storeId(), draft.id, { lines: [line], email: "filed@example.com" }, null)).rejects.toThrow(/completed/i);
    // …and its custom data is not, because those are the merchant's own notes on the record. The
    // draft page therefore leaves the card writable rather than locking a control the service would
    // still accept from a crafted call.
    await setOwnerMetafields(storeId(), "DRAFTORDER", draft.id, [{ namespace: "custom", key, value: "Cabinet 3" }]);
    expect((await valueOf("DRAFTORDER", draft.id, key))?.value).toBe("Cabinet 3");
  });

  it("shows a definition with no value as an empty field, with its definition attached", async () => {
    const key = await defineOn("LOCATION", { name: "Square metres", type: "number_integer" });
    const field = await valueOf("LOCATION", ctx.location.id, key);

    expect(field).toMatchObject({ namespace: "custom", key, type: "number_integer", value: null });
    // without the definition the card has no label, no help text and no rules to check against
    expect(field?.definition).toMatchObject({ name: "Square metres", pinned: false });

    // the card's own loader (what the three pages call) answers the same way
    const card = await loadMetafieldCard(storeId(), "LOCATION", ctx.location.id);
    expect(card.find((f) => f.key === key)).toMatchObject({ value: null, referenceLabels: {} });
  });
});

describe("an owner of another store is not an owner here", () => {
  it("refuses another store's location, and its own location is fine", async () => {
    expect(await ownerExists(db, storeId(), "LOCATION", other.location.id)).toBe(false);
    expect(await ownerExists(db, storeId(), "LOCATION", ctx.location.id)).toBe(true);

    // and the write path refuses it too: there is no foreign key, so this check is the whole guard
    const key = await defineOn("LOCATION");
    await expect(setOwnerMetafields(storeId(), "LOCATION", other.location.id, [{ namespace: "custom", key, value: "Not mine" }])).rejects.toThrow(/no longer exists/);
    expect(await db.metafield.count({ where: { ownerType: "LOCATION", ownerId: other.location.id } })).toBe(0);
  });

  it("refuses a made-up id for SHOP, which only the store's own id answers", async () => {
    expect(await ownerExists(db, storeId(), "SHOP", randomUUID())).toBe(false);
    expect(await ownerExists(db, storeId(), "SHOP", other.store.id)).toBe(false);
    expect(await ownerExists(db, storeId(), "SHOP", storeId())).toBe(true);

    const key = await defineOn("SHOP");
    await expect(setOwnerMetafields(storeId(), "SHOP", other.store.id, [{ namespace: "custom", key, value: "Not mine" }])).rejects.toThrow(/no longer exists/);
  });

  it("refuses a draft order of another store", async () => {
    const theirs = await saveDraftOrder(other.store.id, null, { lines: [{ custom: true, title: "Their item", price: 100, quantity: 1, taxable: false, requiresShipping: false }], email: "theirs@example.com" }, null);
    expect(await ownerExists(db, storeId(), "DRAFTORDER", theirs.id)).toBe(false);
    expect(await ownerExists(db, storeId(), "DRAFTORDER", draftId)).toBe(true);
  });
});
