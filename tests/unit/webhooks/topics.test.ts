import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * The topic catalogue against the Prisma enum, the payload builders and the client bundle.
 * Everything here is pure data, which is the point: the "Add endpoint" dialog imports topics.ts.
 */

import { EMITTED_TOPICS, hasSampleData, sampleEnvelope, TOPIC_GROUPS, TOPICS, topicInfo, WEBHOOK_API_VERSION } from "@/server/modules/webhooks/topics";
import { TOPIC_PAYLOAD_BUILDERS } from "@/server/modules/webhooks/payloads";
import { NEVER_SENT } from "../../support/webhook-secrets";

const SHOP = { id: "store-1", handle: "demo", name: "Demo Store", domain: null };

/** The WebhookTopic values Postgres actually has, read straight out of the schema. */
function prismaTopics(): string[] {
  const schema = readFileSync(new URL("../../../prisma/schema.prisma", import.meta.url), "utf8");
  const block = schema.match(/enum WebhookTopic \{([^}]*)\}/);
  if (!block) throw new Error("WebhookTopic is not in prisma/schema.prisma");
  return block[1]
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("/"));
}

describe("the catalogue", () => {
  it("covers every value of the Prisma enum, and invents none", () => {
    expect([...TOPICS.map((t) => t.topic)].sort()).toEqual([...prismaTopics()].sort());
  });

  it("gives every topic a unique wire name, a label and a group", () => {
    const wires = new Set<string>();
    for (const topic of TOPICS) {
      expect(topic.wire, `${topic.topic} has no wire name`).toMatch(/^[a-z_]+\/[a-z_]+$/);
      expect(wires.has(topic.wire), `${topic.wire} is used twice`).toBe(false);
      wires.add(topic.wire);
      expect(topic.label.length).toBeGreaterThan(0);
      expect(topic.description.length).toBeGreaterThan(0);
      expect(TOPIC_GROUPS.some((g) => g.id === topic.group)).toBe(true);
    }
  });

  it("offers only the topics something actually emits", () => {
    expect(EMITTED_TOPICS.length).toBe(23);
    for (const topic of EMITTED_TOPICS) expect(topicInfo(topic).emitted).toBe(true);
    // the rest of Appendix A.20 stays in the enum so a later area never needs an ALTER TYPE
    for (const later of ["ORDER_TRANSACTIONS_CREATE", "DRAFT_ORDERS_CREATE"] as const) {
      expect(topicInfo(later).emitted).toBe(false);
      expect(EMITTED_TOPICS).not.toContain(later);
    }
  });

  it("offers both fulfillment topics, which the order paths now emit", () => {
    for (const topic of ["FULFILLMENTS_UPDATE", "FULFILLMENT_EVENTS_CREATE"] as const) {
      expect(topicInfo(topic).emitted).toBe(true);
      expect(EMITTED_TOPICS).toContain(topic);
      expect(TOPIC_PAYLOAD_BUILDERS[topic as keyof typeof TOPIC_PAYLOAD_BUILDERS], `${topic} has no payload builder`).toBeTypeOf("function");
      expect(hasSampleData(topic), `${topic} has no sample payload`).toBe(true);
    }
  });

  it("has a payload builder and a sample for every topic it offers", () => {
    for (const topic of EMITTED_TOPICS) {
      expect(TOPIC_PAYLOAD_BUILDERS[topic as keyof typeof TOPIC_PAYLOAD_BUILDERS], `${topic} has no payload builder`).toBeTypeOf("function");
      expect(hasSampleData(topic), `${topic} has no sample payload`).toBe(true);
    }
  });

  it("throws on a topic that doesn't exist rather than sending a blank one", () => {
    expect(() => topicInfo("NOT_A_TOPIC" as never)).toThrow(/Unknown webhook topic/);
  });
});

describe("sampleEnvelope", () => {
  it("has the shape a real emission produces", () => {
    const envelope = sampleEnvelope("ORDERS_PAID", SHOP, "event-1");
    expect(Object.keys(envelope)).toEqual(["apiVersion", "topic", "eventId", "occurredAt", "test", "shop", "data"]);
    expect(envelope.apiVersion).toBe(WEBHOOK_API_VERSION);
    expect(envelope.topic).toBe("orders/paid");
    expect(envelope.eventId).toBe("event-1");
    expect(envelope.test).toBe(true);
    expect(envelope.shop).toEqual(SHOP);
    expect(new Date(envelope.occurredAt).toISOString()).toBe(envelope.occurredAt);
  });

  it("never carries anything secret, even in the samples", () => {
    // the samples are held to the same list the real deliveries are (tests/support/webhook-secrets.ts),
    // plus three names only a sample could plausibly invent — one promise, not two that drift apart
    const denied = [...NEVER_SENT, "giftCardCode", "password", "userId"];
    for (const topic of EMITTED_TOPICS) {
      const json = JSON.stringify(sampleEnvelope(topic, SHOP));
      for (const field of denied) expect(json, `${topic} sample mentions ${field}`).not.toContain(field);
    }
  });
});

describe("the module graph", () => {
  it("keeps topics.ts pure data, so importing it from a client component pulls in no server code", () => {
    const source = readFileSync(new URL("../../../src/server/modules/webhooks/topics.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/^import "server-only";/m);
    // a type-only import of the enum is erased at compile time; a value import would not be
    const imports = [...source.matchAll(/^import .*$/gm)].map((m) => m[0]);
    expect(imports).toEqual(['import type { WebhookTopic } from "@/generated/prisma/client";']);
  });
});
