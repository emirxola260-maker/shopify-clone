import "server-only";
import type { Prisma, WebhookTopic } from "@/generated/prisma/client";
import { db } from "@/server/db";
import type { WebhookShop } from "./topics";

/**
 * The reason emission is free for a store with no endpoints.
 *
 * emitWebhook() runs inside hot transactions — moveInventory fires once per stock line of every
 * order — so the common case (nobody subscribed) must cost nothing. This process-local map answers
 * "does this store listen to this topic?" from memory, and only a hit goes on to query the
 * subscriptions and build a payload.
 *
 * Staleness, stated out loud, and it is two windows rather than one. A store that listens to
 * something holds its entry for 30 seconds; a store that listens to nothing holds it for 5. In this
 * process a subscription write drops the entry immediately, but on a second serverless instance a
 * brand-new endpoint misses at most 5 s of events, while a just-deleted one can still receive for up
 * to 30 s. "Send test" bypasses the cache entirely, so a merchant can always prove an endpoint works
 * straight away.
 *
 * Why the short window is affordable exactly where the cache matters most: load() is bounded by
 * time, not by traffic. It runs once per store per process per TTL however busy the writes are —
 * moveInventory fires emitWebhook once per stock line of every order and every one of those is a
 * map lookup — so a 5 s empty window costs at most about 12 reloads a minute per store per instance.
 * A reload is four small reads (the subscriptions, the organization, the store and its primary
 * domain) issued together, and on the order paths a miss lands inside the caller's transaction, one
 * of which is holding a row lock — that is the real cost, and at twelve a minute it is still small.
 * The 30 s window is kept for the non-empty case because that path already pays for the subscription
 * read and the payload build, and shortening it buys nothing.
 */

const TTL_MS = 30_000;
/** A store nobody has subscribed for yet: worth re-asking sooner, so a new endpoint starts quickly. */
const EMPTY_TTL_MS = 5_000;

type Entry = { topics: Set<WebhookTopic>; shop: WebhookShop; expiresAt: number };

const cache = new Map<string, Entry>();

type Client = Prisma.TransactionClient | typeof db;

/** Drop a store's entry after any subscription write, so this process sees the change at once. */
export function bustWebhookCache(storeId: string) {
  cache.delete(storeId);
}

/** Forget everything (tests, and a belt-and-braces hook for a long-lived process). */
export function clearWebhookCache() {
  cache.clear();
}

async function load(client: Client, storeId: string): Promise<Entry> {
  const [subscribed, organization, store, domain] = await Promise.all([
    client.webhookSubscription.groupBy({ by: ["topic"], where: { storeId, enabled: true } }),
    client.organization.findUnique({ where: { id: storeId }, select: { slug: true } }),
    client.store.findUnique({ where: { id: storeId }, select: { name: true } }),
    client.domain.findFirst({ where: { storeId, isPrimary: true, verificationStatus: "VERIFIED" }, select: { host: true } }),
  ]);
  const topics = new Set(subscribed.map((row) => row.topic));
  return {
    topics,
    // a store IS an organization (same id), so the slug is the handle merchants type
    shop: { id: storeId, handle: organization?.slug ?? storeId, name: store?.name ?? "", domain: domain?.host ?? null },
    expiresAt: Date.now() + (topics.size > 0 ? TTL_MS : EMPTY_TTL_MS),
  };
}

/** The cached answer for a store, loading it once per TTL. */
export async function webhookContext(client: Client, storeId: string): Promise<Entry> {
  const hit = cache.get(storeId);
  if (hit && hit.expiresAt > Date.now()) return hit;
  const entry = await load(client, storeId);
  cache.set(storeId, entry);
  return entry;
}

/** Both windows, so a test can name them rather than hard-code 30_000 beside the module that owns it. */
export { TTL_MS as WEBHOOK_CACHE_TTL_MS, EMPTY_TTL_MS as WEBHOOK_CACHE_EMPTY_TTL_MS };

/** The store stub an envelope carries, without the topic set (used by "Send test"). */
export async function webhookShop(storeId: string): Promise<WebhookShop> {
  return (await webhookContext(db, storeId)).shop;
}
