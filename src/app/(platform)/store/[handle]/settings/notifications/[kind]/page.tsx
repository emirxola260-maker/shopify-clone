import { notFound } from "next/navigation";
import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { getNotificationTemplate } from "@/server/modules/notifications";
import { kindFromSlug, notificationInfo, notificationSlug } from "@/server/modules/notifications/catalog";
import { suspended } from "@/components/suspended";
import { NotificationEditor } from "./notification-editor";

export const metadata = { title: "Notification" };

export default suspended(async function NotificationPage({ params }: PageProps<"/store/[handle]/settings/notifications/[kind]">) {
  const { handle, kind: slug } = await params;
  const kind = kindFromSlug(slug);
  if (!kind) notFound();
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const [row, canWrite] = await Promise.all([
    getNotificationTemplate(store.id, kind),
    requireStore(handle, { settings: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  const info = notificationInfo(kind);

  return (
    <NotificationEditor
      key={row?.updatedAt?.toISOString() ?? "default"}
      handle={handle}
      slug={notificationSlug(kind)}
      info={{
        kind,
        title: info.title,
        description: info.description,
        audience: info.audience,
        control: info.control,
        alwaysReason: info.alwaysReason ?? null,
        defaultSubject: info.defaultSubject,
        placeholders: [...info.placeholders],
      }}
      canWrite={canWrite}
      initial={{ enabled: row?.enabled ?? true, subject: row?.subject ?? "", intro: row?.body ?? "" }}
    />
  );
});
