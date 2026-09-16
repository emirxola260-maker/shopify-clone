import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { listDeliveries, listSubscriptions } from "@/server/modules/webhooks";
import { topicInfo } from "@/server/modules/webhooks/topics";
import { dateTimeLabel, shortDateLabel } from "@/lib/dates";
import { suspended } from "@/components/suspended";
import { WebhooksManager, type EndpointRow } from "./webhooks-manager";
import type { DeliveryRow } from "./delivery-status";

export const metadata = { title: "Webhooks" };

export default suspended(async function WebhooksSettingsPage({ params }: PageProps<"/store/[handle]/settings/webhooks">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const [subscriptions, deliveries, canWrite] = await Promise.all([
    listSubscriptions(store.id),
    listDeliveries(store.id, { take: 50 }),
    requireStore(handle, { settings: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  const zone = store.ianaTimezone;
  const byId = new Map(subscriptions.map((s) => [s.id, s]));

  const endpoints: EndpointRow[] = subscriptions.map((s) => ({
    id: s.id,
    topic: s.topic,
    wire: topicInfo(s.topic).wire,
    label: topicInfo(s.topic).label,
    uri: s.uri,
    enabled: s.enabled,
    disabledReason: s.disabledReason,
    secretLast4: s.secretLast4,
    lastStatus: s.lastStatus,
    lastDeliveryAt: s.lastDeliveryAt ? dateTimeLabel(s.lastDeliveryAt, zone) : null,
  }));

  const rows: (DeliveryRow & { endpointId: string; endpointUri: string })[] = deliveries.map((d) => ({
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
    endpointId: d.subscriptionId,
    endpointUri: byId.get(d.subscriptionId)?.uri ?? "(deleted endpoint)",
  }));

  return <WebhooksManager handle={handle} endpoints={endpoints} deliveries={rows} canWrite={canWrite} />;
});
