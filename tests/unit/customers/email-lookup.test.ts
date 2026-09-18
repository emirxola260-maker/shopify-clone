import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * One implementation of "which customer in this store has this address".
 *
 * `findCustomerIdByEmail` (`src/server/modules/customers/consent.ts`) exists because the same eight
 * lines had already been written twice — once inside `findOrCreateCustomer` and once as
 * `customerIdForEmail` in the suppression module — and a third copy was about to be written by the
 * item that rewires the `mode: "insensitive"` lookups. Copies of this particular query are not a
 * style problem. The rule it encodes is that an address is compared with `=` on `lower("email")` and
 * never with ILIKE, because `_` and `%` are ordinary characters in a local part; every copy is a
 * place where a later hand can reach for `{ equals, mode: "insensitive" }` instead and attach an
 * order, a login or a suppression to somebody's lookalike. Prose in a docblock cannot stop that, so
 * this case counts the copies.
 *
 * What it looks for is narrow on purpose: a file that both reads `FROM "Customer"` and compares
 * `lower("email")` against a bound parameter. That is the single-address equality this helper owns.
 * It deliberately does not flag `lower("email") = ANY(...)` (the batch read in
 * `notifications/suppression.ts` answers a whole page at once and cannot be this helper), nor
 * `lower("email")` against another table — `DiscountUsage`, `Review`, Better Auth's `user` — which
 * are different questions about different rows.
 *
 * Adding a file here is allowed; adding one without a reason is not.
 */

const SRC = path.resolve(__dirname, "../../../src");

/** Files that may hold a customer-by-folded-email equality of their own, and why. */
const ALLOWED: Record<string, string> = {
  "server/modules/customers/consent.ts": "findCustomerIdByEmail — the helper itself, the one every other surface calls",
  "server/modules/customers/mutations.ts":
    "assertUniqueContact asks a different question: is there *another* customer with this address (`\"id\" <> $n`), which is a duplicate check before a write, not a lookup",
};

/** `lower("email")` compared against a bound parameter — the single-address equality, not `= ANY(...)`. */
const SINGLE_ADDRESS_EQUALITY = /lower\("email"\)\s*=\s*\$\{/;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "generated" || entry === "node_modules") continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

describe("customer lookup by email", () => {
  it("is spelled in one place, plus the duplicate check that asks a different question", () => {
    const offenders = sourceFiles(SRC)
      .filter((file) => {
        const text = readFileSync(file, "utf8");
        return text.includes('FROM "Customer"') && SINGLE_ADDRESS_EQUALITY.test(text);
      })
      .map((file) => path.relative(SRC, file).split(path.sep).join("/"))
      .sort();

    expect(offenders).toEqual(Object.keys(ALLOWED).sort());
  });

  it("names a reason for every file it allows", () => {
    for (const [file, reason] of Object.entries(ALLOWED)) expect(reason.length, file).toBeGreaterThan(20);
  });
});
