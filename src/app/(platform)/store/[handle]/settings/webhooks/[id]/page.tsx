import { notFound } from "next/navigation";
import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { getSubscription, listDeliveryDetails, webhookShop } from "@/server/modules/webhooks";
import { sampleEnvelope, topicInfo, WEBHOOK_API_VERSION } from "@/server/modules/webhooks/topics";
import { AdminPage, Card } from "@/components/admin/page";
import { suspended } from "@/components/suspended";
import { dateTimeLabel, shortDateLabel } from "@/lib/dates";
import { EndpointSettings } from "./endpoint-settings";
import { DeliveryLog, type DeliveryDetailRow } from "./delivery-log";

export const metadata = { title: "Webhook endpoint" };

/** Exactly what a receiver sees, written out so nobody has to guess from a log line. */
const HEADERS: readonly [name: string, meaning: string][] = [
  ["X-Shopcraft-Hmac-SHA256", "base64(HMAC-SHA256(secret, raw body)) — verify this before parsing"],
  ["X-Shopcraft-Topic", "the event, e.g. orders/paid"],
  ["X-Shopcraft-Store", "the store handle"],
  ["X-Shopcraft-Store-Id", "the store's id"],
  ["X-Shopcraft-Event-Id", "one id per event, the same on every retry — dedupe on it"],
  ["X-Shopcraft-Delivery-Id", "this endpoint's delivery row"],
  ["X-Shopcraft-Attempt", "1 for the first try"],
  ["X-Shopcraft-Api-Version", WEBHOOK_API_VERSION],
  ["X-Shopcraft-Triggered-At", "when the write happened (ISO-8601)"],
  ["X-Shopcraft-Test", "only on a Send test"],
];

const SNIPPET = `import crypto from "node:crypto";

// read the RAW body — a re-serialized JSON object will not verify
const expected = crypto.createHmac("sha256", process.env.SHOPCRAFT_WEBHOOK_SECRET)
  .update(rawBody, "utf8")
  .digest("base64");

const ok = crypto.timingSafeEqual(
  Buffer.from(expected),
  Buffer.from(request.headers["x-shopcraft-hmac-sha256"] ?? ""),
);
// answer 2xx quickly, then do the work; anything else is retried`;

export default suspended(async function WebhookEndpointPage({ params }: PageProps<"/store/[handle]/settings/webhooks/[id]">) {
  const { handle, id } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const subscription = await getSubscription(store.id, id);
  if (!subscription) notFound();

  const [deliveries, shop, canWrite] = await Promise.all([
    listDeliveryDetails(store.id, subscription.id),
    webhookShop(store.id),
    requireStore(handle, { settings: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  const info = topicInfo(subscription.topic);
  const zone = store.ianaTimezone;

  const rows: DeliveryDetailRow[] = deliveries.map((d) => ({
    id: d.id,
    wire: topicInfo(d.topic).wire,
    status: d.status,
    attempts: d.attempts,
    lastResponseStatus: d.lastResponseStatus,
    lastError: d.lastError,
    test: d.test,
    nextAttemptAtShort: d.nextAttemptAt ? dateTimeLabel(d.nextAttemptAt, zone) : null,
    createdAtShort: shortDateLabel(d.createdAt, zone),
    createdAtLong: dateTimeLabel(d.createdAt, zone),
    payload: JSON.stringify(d.payload, null, 2),
    responseBody: d.lastResponseBody,
  }));

  return (
    <AdminPage title={info.wire} subtitle={info.description} backHref={`/store/${handle}/settings/webhooks`}>
      <div className="space-y-4">
        <EndpointSettings
          handle={handle}
          id={subscription.id}
          wire={info.wire}
          initialUri={subscription.uri}
          initialEnabled={subscription.enabled}
          secretLast4={subscription.secretLast4}
          disabledReason={subscription.disabledReason}
          canWrite={canWrite}
        />

        <Card title="What your server receives">
          <div className="space-y-3 text-[13px]">
            <p className="text-[var(--p-text-subdued)]">
              <code className="font-mono text-xs">POST {subscription.uri}</code> with <code className="font-mono text-xs">Content-Type: application/json; charset=utf-8</code>. Answer 2xx to
              accept it; anything else — including a redirect — counts as a failure and is retried.
            </p>
            <table className="w-full text-[13px]" aria-label="Request headers">
              <tbody>
                {HEADERS.map(([name, meaning]) => (
                  <tr key={name} className="border-t border-[var(--p-border)] align-top">
                    <td className="py-1.5 pr-3 font-mono text-xs whitespace-nowrap">{name}</td>
                    <td className="py-1.5 text-[var(--p-text-subdued)]">{meaning}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card title="Verifying the signature">
          <pre className="overflow-auto rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)] p-2 font-mono text-[11px] whitespace-pre-wrap">{SNIPPET}</pre>
        </Card>

        <Card title="Sample payload">
          <pre className="max-h-96 overflow-auto rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)] p-2 font-mono text-[11px] whitespace-pre-wrap">
            {JSON.stringify(sampleEnvelope(subscription.topic, shop), null, 2)}
          </pre>
        </Card>

        <DeliveryLog handle={handle} deliveries={rows} canWrite={canWrite} />
      </div>
    </AdminPage>
  );
});
