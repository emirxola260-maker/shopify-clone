import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The Phase 6 groundwork's hand-written constraints, against the real database.
 *
 * Two of this wave's uniques are expression indexes, which Prisma's schema language cannot say and
 * `migrate diff` cannot see — they exist only in hand-written SQL at the foot of a migration, and a
 * `// -- migration SQL:` comment beside the model is all that points at them. That makes them
 * exactly the kind of thing a later `migrate diff` or a rewritten model can drop without anything
 * turning red, so they are pinned here rather than trusted.
 *
 * This file belongs to the groundwork hand. A builder that needs a case about its own feature
 * writes its own file (see the wave's standing rules in docs/PLAN.md).
 */

import { randomUUID } from "node:crypto";
import { db } from "@/server/db";
import { createTestStore } from "../support/fixtures";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
const storeId = () => ctx.store.id;

beforeAll(async () => {
  ctx = await createTestStore("Groundwork constraints store");
});

// the store cascades to both tables, so nothing this file writes outlives it
afterAll(async () => {
  await ctx.cleanup();
});

describe("EmailSuppression folds the address it is keyed on", () => {
  /**
   * The model documents `email` as stored folded. Before
   * 20260918090200_phase6_email_suppression_fold that was a convention and nothing else: the
   * `@@unique([storeId, email])` Prisma manages is a plain case-sensitive btree, so a store could
   * hold two suppressions for one address and a read that forgot to fold would miss the row that
   * says "never mail this person again".
   */
  it("refuses a second row whose address differs only by case", async () => {
    const local = `bounce-${randomUUID().slice(0, 8)}`;
    await db.emailSuppression.create({ data: { storeId: storeId(), email: `${local}@example.com`, reason: "BOUNCED" } });

    await expect(db.emailSuppression.create({ data: { storeId: storeId(), email: `${local.toUpperCase()}@Example.COM`, reason: "COMPLAINED" } })).rejects.toThrow(
      /EmailSuppression_storeId_email_lower_key|Unique constraint/,
    );

    const rows = await db.emailSuppression.findMany({ where: { storeId: storeId() } });
    expect(rows).toHaveLength(1);
  });

  it("still lets two stores suppress the same address", async () => {
    const other = await createTestStore("Second groundwork store");
    const email = `shared-${randomUUID().slice(0, 8)}@example.com`;
    try {
      await db.emailSuppression.create({ data: { storeId: storeId(), email, reason: "MANUAL" } });
      await db.emailSuppression.create({ data: { storeId: other.store.id, email, reason: "MANUAL" } });
      expect(await db.emailSuppression.count({ where: { email } })).toBe(2);
    } finally {
      await other.cleanup();
      await db.emailSuppression.deleteMany({ where: { storeId: storeId(), email } });
    }
  });
});

describe("Customer folds its email too, and only where it has one", () => {
  /**
   * The sibling index this one was modelled on. Partial on NOT NULL, because redaction nulls the
   * address and many redacted customers must coexist in one store.
   */
  it("refuses a second customer whose email differs only by case", async () => {
    const local = `ada-${randomUUID().slice(0, 8)}`;
    await db.customer.create({ data: { storeId: storeId(), firstName: "Ada", email: `${local}@example.com` } });

    await expect(db.customer.create({ data: { storeId: storeId(), firstName: "Ada", email: `${local.toUpperCase()}@Example.COM` } })).rejects.toThrow(
      /Customer_storeId_email_lower_key|Unique constraint/,
    );
  });

  it("lets a store hold many customers with no email at all", async () => {
    await db.customer.create({ data: { storeId: storeId(), firstName: "Nobody", email: null } });
    await db.customer.create({ data: { storeId: storeId(), firstName: "Nobody Else", email: null } });
    expect(await db.customer.count({ where: { storeId: storeId(), email: null } })).toBe(2);
  });
});
