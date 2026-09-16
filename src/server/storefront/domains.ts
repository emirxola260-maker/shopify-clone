import "server-only";
import { headers } from "next/headers";
import { cacheLife, cacheTag } from "next/cache";
import { db } from "@/server/db";
import { tags } from "@/server/cache";
import { ROOT_DOMAIN } from "@/lib/hosts";

/**
 * Where a store's storefront belongs. Once a merchant has made one of their domains primary, every
 * other address — the other domains they connected, and the {handle}.{root} subdomain — sends
 * visitors there, so a store has one address in the browser bar and in search results.
 */
export async function verifiedDomains(storeId: string) {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.store(storeId));
  return db.domain.findMany({
    where: { storeId, verificationStatus: "VERIFIED" },
    select: { host: true, isPrimary: true, redirectToPrimary: true },
    orderBy: { host: "asc" },
  });
}

const local = ROOT_DOMAIN.startsWith("localhost") || ROOT_DOMAIN.startsWith("127.");
export const storefrontOrigin = (host: string) => `${local ? "http" : "https"}://${host}${local ? `:${ROOT_DOMAIN.split(":")[1] ?? "80"}` : ""}`;

/** The address this request should be on instead, or null when it is already on the right one. */
export async function primaryRedirect(storeId: string, current: { mode: string; key: string }) {
  const domains = await verifiedDomains(storeId);
  const primary = domains.find((d) => d.isPrimary);
  if (!primary) return null;
  const here = current.mode === "domain" ? current.key : null;
  if (here === primary.host) return null;
  // a connected domain decides for itself; the platform subdomain follows the primary domain
  const from = here ? domains.find((d) => d.host === here) : null;
  const redirects = from ? from.redirectToPrimary : primary.redirectToPrimary;
  if (!redirects) return null;
  const path = (await headers()).get("x-storefront-path") || "/";
  return `${storefrontOrigin(primary.host)}${path}`;
}
