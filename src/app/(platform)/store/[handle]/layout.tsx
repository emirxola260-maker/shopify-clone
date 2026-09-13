import { Suspense } from "react";
import { requireStoreOrRedirect } from "@/server/session";
import { listStoresForUser } from "@/server/modules/stores";
import { storefrontUrl } from "@/lib/hosts";
import { AdminSidebar } from "@/components/admin/sidebar";
import { AdminTopbar } from "@/components/admin/topbar";
import { PageSkeleton } from "@/components/suspended";

export default function StoreAdminLayout({ children, params }: LayoutProps<"/store/[handle]">) {
  return (
    <div className="flex h-screen flex-col">
      <Suspense fallback={<div className="h-14 bg-[var(--p-topbar-bg)]" />}>
        <Topbar params={params} />
      </Suspense>
      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-60 shrink-0 border-r border-[var(--p-border)] bg-[var(--p-nav-bg)] md:block">
          <Suspense fallback={null}>
            <Sidebar params={params} />
          </Suspense>
        </aside>
        <main className="min-w-0 flex-1 overflow-y-auto">
          <Suspense fallback={<PageSkeleton />}>{children}</Suspense>
        </main>
      </div>
    </div>
  );
}

async function Topbar({ params }: Pick<LayoutProps<"/store/[handle]">, "params">) {
  const { handle } = await params;
  const { session, store } = await requireStoreOrRedirect(handle);
  const stores = await listStoresForUser(session.user.id);
  return (
    <AdminTopbar
      current={{ id: store.id, name: store.name, handle }}
      stores={stores.map((s) => ({ id: s.store.id, name: s.store.name, handle: s.handle }))}
      user={{ name: session.user.name, email: session.user.email }}
      storefrontUrl={storefrontUrl(handle)}
    />
  );
}

async function Sidebar({ params }: Pick<LayoutProps<"/store/[handle]">, "params">) {
  const { handle } = await params;
  return <AdminSidebar handle={handle} />;
}
