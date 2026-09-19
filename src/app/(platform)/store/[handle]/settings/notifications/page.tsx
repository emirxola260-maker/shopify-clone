import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { listEmailSuppressions, listNotificationTemplates, listRecentDeliveries, suppressionReasonText, type DeliveryView } from "@/server/modules/notifications";
import { SuppressionList } from "./suppression-list";
import { NOTIFICATIONS, NOTIFICATION_GROUPS, notificationInfo, notificationSlug, type NotificationInfo } from "@/server/modules/notifications/catalog";
import { AdminPage, Card } from "@/components/admin/page";
import { StatusBadge } from "@/components/admin/fields";
import { suspended } from "@/components/suspended";
import { dateTimeLabel, shortDateLabel } from "@/lib/dates";

export const metadata = { title: "Notifications" };

const DELIVERY_TONES = { SENT: "success", QUEUED: "info", FAILED: "critical", SUPPRESSED: "neutral", BOUNCED: "critical", COMPLAINED: "critical" } as const;
const DELIVERY_LABELS = { SENT: "Sent", QUEUED: "Queued", FAILED: "Failed", SUPPRESSED: "Not sent", BOUNCED: "Bounced", COMPLAINED: "Marked as spam" } as const;

function NotificationRow({ base, info, state }: { base: string; info: NotificationInfo; state: { enabled: boolean; customized: boolean } }) {
  const badges = (
    <span className="flex shrink-0 items-center gap-1.5">
      {!info.sent && <StatusBadge>Not sent yet</StatusBadge>}
      {info.sent && !state.enabled && <StatusBadge tone="critical">Off</StatusBadge>}
      {info.sent && state.customized && <StatusBadge tone="info">Customized</StatusBadge>}
    </span>
  );
  const body = (
    <>
      <span className="min-w-0">
        <span className="block text-[13px] font-medium">{info.title}</span>
        <span className="block text-xs text-[var(--p-text-subdued)]">{info.description}</span>
      </span>
      {badges}
    </>
  );
  if (!info.sent) return <li className="flex items-start justify-between gap-3 px-4 py-3 opacity-70">{body}</li>;
  return (
    <li>
      <Link href={`${base}/${notificationSlug(info.kind)}`} className="flex items-start justify-between gap-3 px-4 py-3 hover:bg-[var(--p-surface-hover)]">
        {body}
        <ChevronRight className="mt-0.5 size-4 shrink-0 text-[var(--p-text-subdued)]" aria-hidden />
      </Link>
    </li>
  );
}

function DeliveryRow({ handle, delivery, zone }: { handle: string; delivery: DeliveryView; zone: string | null }) {
  const info = notificationInfo(delivery.kind);
  return (
    <tr className="border-t border-[var(--p-border)] align-top">
      <td className="px-4 py-2">
        <span className="block font-medium">{info.title}</span>
        <span className="block text-xs text-[var(--p-text-subdued)]">{delivery.subject}</span>
      </td>
      {/* a redaction empties the address and keeps the row: this email really was sent */}
      <td className="px-4 py-2 break-all">{delivery.recipient || <span className="text-[var(--p-text-subdued)]">Redacted</span>}</td>
      <td className="px-4 py-2">
        <StatusBadge tone={DELIVERY_TONES[delivery.status]}>{DELIVERY_LABELS[delivery.status]}</StatusBadge>
        {delivery.reason && <span className="mt-0.5 block text-xs text-[var(--p-text-subdued)]">{delivery.reason}</span>}
      </td>
      <td className="px-4 py-2">
        {delivery.order ? (
          <Link href={`/store/${handle}/orders/${delivery.order.id}`} className="text-[var(--p-link)] hover:underline">
            {delivery.order.name}
          </Link>
        ) : (
          <span className="text-[var(--p-text-subdued)]">—</span>
        )}
      </td>
      <td className="px-4 py-2 whitespace-nowrap text-[var(--p-text-subdued)]" title={dateTimeLabel(delivery.createdAt, zone)}>
        {shortDateLabel(delivery.createdAt, zone)}
      </td>
    </tr>
  );
}

export default suspended(async function NotificationsSettingsPage({ params }: PageProps<"/store/[handle]/settings/notifications">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const [templates, deliveries, suppressions, canWrite] = await Promise.all([
    listNotificationTemplates(store.id),
    listRecentDeliveries(store.id),
    listEmailSuppressions(store.id),
    requireStore(handle, { settings: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  const suppressed = suppressions.map((s) => ({ email: s.email, reasonLabel: suppressionReasonText(s.reason), sinceLabel: shortDateLabel(s.createdAt, store.ianaTimezone), customerId: s.customerId }));
  const byKind = new Map(templates.map((t) => [t.kind, t]));
  const stateOf = (info: NotificationInfo) => {
    const row = byKind.get(info.kind);
    return { enabled: info.control === "toggle" ? (row?.enabled ?? true) : true, customized: Boolean(row?.subject || row?.body) };
  };
  const base = `/store/${handle}/settings/notifications`;

  return (
    <AdminPage title="Notifications" subtitle="The emails your store sends. Edit a subject line, add a message of your own, or turn one off.">
      <div className="space-y-4">
        {NOTIFICATION_GROUPS.map((group) => {
          const items = NOTIFICATIONS.filter((n) => n.group === group.id);
          if (!items.length) return null;
          return (
            <Card key={group.id} title={group.title} padded={false}>
              <ul className="divide-y divide-[var(--p-border)] border-t border-[var(--p-border)]">
                {items.map((info) => (
                  <NotificationRow key={info.kind} base={base} info={info} state={stateOf(info)} />
                ))}
              </ul>
            </Card>
          );
        })}

        {/* keyed on the address, because the ones that matter most — a staff alert address that
            started bouncing — belong to no customer and so appear on no customer's page */}
        <Card title="Addresses this store has stopped emailing" padded={false}>
          <SuppressionList handle={handle} rows={suppressed} canWrite={canWrite} />
        </Card>

        <Card title="Recent emails" padded={false}>
          {deliveries.length === 0 ? (
            <p className="px-4 pb-4 text-[13px] text-[var(--p-text-subdued)]">
              No emails have been sent yet. {canWrite ? "Open a notification above to send yourself a test." : ""}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]" aria-label="Recent emails">
                <thead className="text-left text-xs text-[var(--p-text-subdued)]">
                  <tr>
                    <th className="px-4 py-2 font-medium">Notification</th>
                    <th className="px-4 py-2 font-medium">To</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                    <th className="px-4 py-2 font-medium">Order</th>
                    <th className="px-4 py-2 font-medium">Date</th>
                  </tr>
                </thead>
                <tbody>
                  {deliveries.map((d) => (
                    <DeliveryRow key={d.id} handle={handle} delivery={d} zone={store.ianaTimezone} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </AdminPage>
  );
});
