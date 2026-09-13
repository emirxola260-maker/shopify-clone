/**
 * Development seed: one owner account and one demo store.
 * Run with `pnpm db:seed` (prisma.config.ts → tsx prisma/seed.ts).
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: [".env.local", ".env"], quiet: true });
import { PrismaClient } from "../src/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL ?? process.env.DATABASE_URL! }) });

const OWNER = { email: "owner@example.com", password: "password123", name: "Store Owner" };
const STORE = { name: "Demo Store", handle: "demo", currencyCode: "USD", countryCode: "US" };

async function main() {
  // Better Auth is loaded lazily so the seed can run before the app is built.
  const { auth } = await import("../src/server/auth");

  let user = await db.user.findUnique({ where: { email: OWNER.email } });
  if (!user) {
    const res = await auth.api.signUpEmail({ body: { email: OWNER.email, password: OWNER.password, name: OWNER.name } });
    user = await db.user.findUniqueOrThrow({ where: { id: res.user.id } });
    await db.user.update({ where: { id: user.id }, data: { emailVerified: true, role: "admin" } });
    console.log(`Created owner ${OWNER.email} / ${OWNER.password}`);
  }

  let organization = await db.organization.findUnique({ where: { slug: STORE.handle } });
  if (!organization) {
    organization = await db.organization.create({
      data: { id: crypto.randomUUID(), name: STORE.name, slug: STORE.handle, createdAt: new Date() },
    });
    await db.member.create({
      data: { id: crypto.randomUUID(), organizationId: organization.id, userId: user.id, role: "owner", createdAt: new Date() },
    });
  }

  const store = await db.store.upsert({
    where: { id: organization.id },
    update: {},
    create: {
      id: organization.id,
      name: STORE.name,
      email: OWNER.email,
      shopOwnerName: OWNER.name,
      currencyCode: STORE.currencyCode,
      countryCode: STORE.countryCode,
      ianaTimezone: "UTC",
      description: "A demo store seeded for local development.",
      setupRequired: false,
    },
  });

  await db.location.upsert({
    where: { storeId_name: { storeId: store.id, name: "Shop location" } },
    update: {},
    create: { storeId: store.id, name: "Shop location", countryCode: STORE.countryCode, isDefault: true },
  });

  const member = await db.member.findFirstOrThrow({ where: { organizationId: organization.id, userId: user.id } });
  await db.staffMemberProfile.upsert({
    where: { memberId: member.id },
    update: {},
    create: { storeId: store.id, memberId: member.id, isShopOwner: true },
  });

  console.log(`Seeded store "${STORE.name}" → http://${STORE.handle}.${process.env.ROOT_DOMAIN ?? "localhost:3000"}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
