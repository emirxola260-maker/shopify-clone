/**
 * Development seed: one owner account and one demo store.
 * Run with `pnpm db:seed` (prisma.config.ts → tsx prisma/seed.ts).
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: [".env.local", ".env"], quiet: true });
import { PrismaClient } from "../src/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { seedRefusalReason } from "../src/lib/env";

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL ?? process.env.DATABASE_URL! }) });

const OWNER = { email: "owner@example.com", password: "password123", name: "Store Owner" };
const STORE = { name: "Demo Store", handle: "demo", currencyCode: "USD", countryCode: "US" };

async function main() {
  // This writes a published account whose password is in the file above, with role "admin" — the
  // one role that may create stores even in invite-only mode. So it only runs against a database
  // on this machine, and says which host it refused rather than which flag to guess at.
  const refusal = seedRefusalReason(process.env);
  if (refusal) throw new Error(refusal);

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

  const { seedStoreDefaults } = await import("../src/server/modules/stores");
  await db.$transaction((tx) => seedStoreDefaults(tx, store), { timeout: 30_000 });

  if (!(await db.paymentProvider.findFirst({ where: { storeId: store.id } }))) {
    await db.paymentProvider.create({
      data: { storeId: store.id, kind: "MANUAL", handle: "cash-on-delivery", name: "Cash on Delivery (COD)", instructions: "Pay with cash when your order is delivered.", additionalDetails: "Please have the exact amount ready for the courier." },
    });
  }

  const { seedSampleCatalog } = await import("./sample-catalog");
  if (await seedSampleCatalog(db, store.id)) console.log("Seeded sample catalog (8 products, 4 collections)");

  const member = await db.member.findFirstOrThrow({ where: { organizationId: organization.id, userId: user.id } });
  await db.staffMemberProfile.upsert({
    where: { memberId: member.id },
    update: {},
    create: { storeId: store.id, memberId: member.id, isShopOwner: true },
  });

  // read here rather than imported as a constant: the module body above is what loads .env.local
  const { requireRootDomain } = await import("../src/lib/hosts");
  console.log(`Seeded store "${STORE.name}" → http://${STORE.handle}.${requireRootDomain()}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
