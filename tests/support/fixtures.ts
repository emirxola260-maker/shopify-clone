import { randomUUID } from "node:crypto";
import { db } from "@/server/db";

/** A throwaway store (organization + store + default location) for integration tests. */
export async function createTestStore(name = "Test Store") {
  const id = randomUUID();
  const slug = `t-${id.slice(0, 8)}`;
  await db.organization.create({ data: { id, name, slug, createdAt: new Date() } });
  const store = await db.store.create({ data: { id, name, email: `${slug}@example.com`, currencyCode: "USD", countryCode: "US" } });
  const location = await db.location.create({ data: { storeId: id, name: "Warehouse", countryCode: "US", isDefault: true } });
  return { store, location, cleanup: () => db.organization.delete({ where: { id } }) };
}
