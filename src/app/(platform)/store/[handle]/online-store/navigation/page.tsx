import Link from "next/link";
import { requireStoreOrRedirect } from "@/server/session";
import { listMenus } from "@/server/modules/menus";
import { AdminPage } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Navigation" };

export default suspended(async function NavigationPage({ params }: PageProps<"/store/[handle]/online-store/navigation">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { content: ["read"] });
  const menus = await listMenus(store.id);
  return (
    <AdminPage
      title="Navigation"
      subtitle="Menus appear in your theme's header and footer."
      actions={
        <Button asChild>
          <Link href={`/store/${handle}/online-store/navigation/new`}>Add menu</Link>
        </Button>
      }
    >
      <div className="p-card overflow-hidden">
        <table className="w-full text-[13px]">
          <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
            <tr>
              <th className="px-3 py-2 font-medium">Menu</th>
              <th className="px-2 py-2 font-medium">Menu items</th>
            </tr>
          </thead>
          <tbody>
            {menus.map((m) => (
              <tr key={m.id} className="border-t border-[var(--p-border)] hover:bg-[var(--p-surface-hover)]">
                <td className="px-3 py-2.5">
                  <Link href={`/store/${handle}/online-store/navigation/${m.id}`} className="font-medium hover:underline">
                    {m.title}
                  </Link>
                  <span className="ml-2 text-xs text-[var(--p-text-subdued)]">{m.handle}</span>
                </td>
                <td className="px-2 py-2.5 text-[var(--p-text-subdued)]">{m.topLevel.join(", ") || "No items"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </AdminPage>
  );
});
