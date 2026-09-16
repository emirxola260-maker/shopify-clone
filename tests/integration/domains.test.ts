import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Custom domains against a real database: what a merchant may connect, what the DNS instructions
 * say, and which address a store answers on once one of them is primary. Verification itself asks
 * real DNS for a TXT record, so here it can only fail — the admin flow is covered end to end in
 * tests/e2e/domains-admin.spec.ts.
 */

import { db } from "@/server/db";
import { addDomain, dnsRecords, listDomains, removeDomain, setPrimaryDomain, setRedirectToPrimary, TXT_PREFIX, verifyDomain } from "@/server/modules/domains";
import { domainHostSchema } from "@/lib/schemas/domain";
import { createTestStore } from "../support/fixtures";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
const storeId = () => ctx.store.id;
const run = Date.now().toString(36);
const host = (name: string) => `${name}-${run}.example.com`;

beforeAll(async () => {
  ctx = await createTestStore("Domains");
});

afterAll(async () => {
  await ctx.cleanup();
});

describe("what can be connected", () => {
  it("takes a bare host, however it was typed", () => {
    expect(domainHostSchema.parse(" HTTPS://Shop.Example.com/path ")).toBe("shop.example.com");
    expect(domainHostSchema.parse("example.com.")).toBe("example.com");
  });

  it("refuses what isn't a domain", () => {
    for (const bad of ["", "example", "-bad.com", "example.com:3000", "shop example.com", "a".repeat(64) + ".com"]) {
      expect(domainHostSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("refuses the platform's own addresses", async () => {
    await expect(addDomain(storeId(), "demo.localhost")).rejects.toThrow();
  });

  it("refuses a domain another store has", async () => {
    const other = await createTestStore("Other domains");
    await addDomain(other.store.id, host("taken"));
    await expect(addDomain(storeId(), host("taken"))).rejects.toThrow(/connected to another store/);
    await other.cleanup();
  });

  it("refuses the same domain twice", async () => {
    await addDomain(storeId(), host("twice"));
    await expect(addDomain(storeId(), host("twice"))).rejects.toThrow(/already connected/);
  });
});

describe("the records a merchant has to add", () => {
  it("asks a subdomain for a CNAME and an apex for an A record, plus the challenge either way", () => {
    const sub = dnsRecords("shop.example.com", "token-1");
    expect(sub[0]).toMatchObject({ type: "TXT", name: `${TXT_PREFIX}.shop.example.com`, value: "token-1" });
    expect(sub[1].type).toBe("CNAME");
    expect(dnsRecords("example.com", "token-1")[1].type).toBe("A");
  });

  it("gives every domain its own challenge value", async () => {
    const a = await addDomain(storeId(), host("challenge-a"));
    const b = await addDomain(storeId(), host("challenge-b"));
    expect(a.verificationToken).not.toBe(b.verificationToken);
    const listed = await listDomains(storeId());
    expect(listed.find((d) => d.host === a.host)?.records[0].value).toBe(a.verificationToken);
  });
});

describe("verifying and choosing the primary address", () => {
  it("fails, and says why, when the TXT record isn't there", async () => {
    const domain = await addDomain(storeId(), host("unverified"));
    const result = await verifyDomain(storeId(), domain.id);
    expect(result.verified).toBe(false);
    expect(result.note).toContain(TXT_PREFIX);
    expect((await db.domain.findUniqueOrThrow({ where: { id: domain.id } })).verificationStatus).toBe("FAILED");
  });

  it("won't make an unverified domain primary", async () => {
    const domain = await addDomain(storeId(), host("not-yet"));
    await expect(setPrimaryDomain(storeId(), domain.id)).rejects.toThrow(/Verify the domain/);
  });

  it("moves the primary flag, and keeps only one", async () => {
    const [a, b] = [await addDomain(storeId(), host("primary-a")), await addDomain(storeId(), host("primary-b"))];
    await db.domain.updateMany({ where: { id: { in: [a.id, b.id] } }, data: { verificationStatus: "VERIFIED" } });
    await setPrimaryDomain(storeId(), a.id);
    await setPrimaryDomain(storeId(), b.id);
    const primaries = await db.domain.findMany({ where: { storeId: storeId(), isPrimary: true }, select: { host: true } });
    expect(primaries.map((p) => p.host)).toEqual([b.host]);
  });

  it("lets a domain stop redirecting", async () => {
    const domain = await addDomain(storeId(), host("keeps-its-own"));
    expect(domain.redirectToPrimary).toBe(true);
    expect((await setRedirectToPrimary(storeId(), domain.id, false)).redirectToPrimary).toBe(false);
  });

  it("removes a domain, and nothing of another store's", async () => {
    const other = await createTestStore("Other removals");
    const theirs = await addDomain(other.store.id, host("theirs"));
    const mine = await addDomain(storeId(), host("mine"));
    expect(await removeDomain(storeId(), mine.id)).toEqual({ host: mine.host });
    await expect(removeDomain(storeId(), theirs.id)).rejects.toThrow(/not found/);
    expect(await db.domain.findUnique({ where: { id: theirs.id } })).not.toBeNull();
    await other.cleanup();
  });
});
