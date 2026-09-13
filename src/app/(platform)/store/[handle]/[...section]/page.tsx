import { Construction } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { adminNav, salesChannels, settingsNav } from "@/components/admin/nav";
import { suspended } from "@/components/suspended";

/**
 * Placeholder for every admin section not built yet. Each phase replaces the
 * relevant routes with real pages; this catch-all keeps navigation working.
 */
const phaseFor: Record<string, number> = {
  products: 1,
  content: 1,
  "online-store": 1,
  orders: 2,
  discounts: 2,
  customers: 3,
  analytics: 3,
  marketing: 5,
  settings: 3,
};

export default suspended(async function SectionPlaceholder({ params }: PageProps<"/store/[handle]/[...section]">) {
  const { handle, section } = await params;
  await requireStoreOrRedirect(handle);
  const [root] = section;
  const item = [...adminNav, ...salesChannels, settingsNav].find((n) => n.href === `/${root}`);
  const title = item?.label ?? root.replace(/-/g, " ");
  const phase = phaseFor[root] ?? 4;

  return (
    <AdminPage title={title}>
      <Card padded={false}>
        <EmptyState
          heading={`${title} is coming in Phase ${phase}`}
          image={
            <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
              <Construction className="size-6 text-[var(--p-text-subdued)]" />
            </span>
          }
        >
          This section of the admin is part of a later phase of the build. The navigation is in its final shape so nothing moves later.
        </EmptyState>
      </Card>
    </AdminPage>
  );
});
