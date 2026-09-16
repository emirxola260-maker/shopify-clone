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
 * Staleness, stated out loud: the entry lives 30 seconds. In this process a subscription write
 * drops it immediately, but on a second serverless instance a brand-new endpoint can miss up to
 * 30 s of events and a just-deleted one can still receive for up to 30 s. "Send test" bypasses the
 * cache entirely, so a merchant can always prove an endpoint works straight away.
 */

const TTL_MS = 30_000;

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
  return {
    topics: new Set(subscribed.map((row) => row.topic)),
    // a store IS an organization (same id), so the slug is the handle merchants type
    shop: { id: storeId, handle: organization?.slug ?? storeId, name: store?.name ?? "", domain: domain?.host ?? null },
    expiresAt: Date.now() + TTL_MS,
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

/** The store stub an envelope carries, without the topic set (used by "Send test"). */
export async function webhookShop(storeId: string): Promise<WebhookShop> {
  return (await webhookContext(db, storeId)).shop;
}
