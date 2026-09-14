import { requireStoreOrRedirect } from "@/server/session";
import { getMemberPermissions, listActivity, listActivityPeople } from "@/server/modules/staff";
import { isActivitySubject, parseDay, subjectLabel, subjectPath, subjectResource, zonedDayBoundary } from "@/server/modules/staff/activity-subjects";
import { can } from "@/server/modules/staff/roles";
import { AdminPage } from "@/components/admin/page";
import { suspended } from "@/components/suspended";
import { listDateLabel, longDateLabel } from "../../orders/_lib/format";
import { ActivityLog, type ActivityEntry } from "./activity-log";

export const metadata = { title: "Store activity log" };

export default suspended(async function ActivityPage({ params, searchParams }: PageProps<"/store/[handle]/settings/activity">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);

  const type = str("type")?.toUpperCase();
  const subjectType = isActivitySubject(type) ? type : undefined;
  const user = str("user")?.trim() || undefined;
  let from = parseDay(str("from"));
  let to = parseDay(str("to"));
  // a reversed range means the same days
  if (from && to && from > to) [from, to] = [to, from];
  const tz = store.ianaTimezone;

  const [result, people, permissions] = await Promise.all([
    listActivity(store.id, {
      subjectType,
      userId: user,
      from: zonedDayBoundary(from, tz) ?? undefined,
      to: zonedDayBoundary(to, tz, true) ?? undefined,
      page: Number(str("page") ?? 1) || 1,
    }),
    listActivityPeople(store.id),
    getMemberPermissions(handle),
  ]);

  // request-time: the session check above already made this render dynamic
  const now = new Date();
  const entries: ActivityEntry[] = result.rows.map((e) => ({
    id: e.id,
    message: e.message,
    type: subjectLabel(e.subjectType),
    // link only to pages this member can open
    href: can(permissions, subjectResource(e.subjectType), "read") ? `/store/${handle}${subjectPath(e.subjectType, e.subjectId, e.action)}` : null,
    when: listDateLabel(e.createdAt, now, tz),
    whenTitle: longDateLabel(e.createdAt, tz),
    person: e.userName,
  }));

  return (
    <AdminPage title="Store activity log" subtitle="Changes made in your store by staff, customers and apps, newest first.">
      <ActivityLog
        entries={entries}
        total={result.total}
        page={result.page}
        pageSize={result.pageSize}
        filters={{ type: subjectType ?? null, user: user ?? null, from, to }}
        people={people}
      />
    </AdminPage>
  );
});
