import { Suspense } from "react";
import { requireStoreOrRedirect } from "@/server/session";
import { listStoresForUser } from "@/server/modules/stores";
import { storefrontUrl } from "@/lib/hosts";
import { AdminSidebar } from "@/components/admin/sidebar";
import { AdminTopbar } from "@/components/admin/topbar";
import { Skeleton } from "@/components/ui/skeleton";

export default async function StoreAdminLayout({ children, params }: { children: React.ReactNode; params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  return (
    <Suspense fallback={<ShellSkeleton />}>
      <Shell handle={handle}>{children}</Shell>
    </Suspense>
  );
}

async function Shell({ handle, children }: { handle: string; children: React.ReactNode }) {
  const { session, store } = await requireStoreOrRedirect(handle);
  const stores = await listStoresForUser(session.user.id);
  return (
    <div className="flex h-screen flex-col">
      <AdminTopbar
        current={{ id: store.id, name: store.name, handle }}
        stores={stores.map((s) => ({ id: s.store.id, name: s.store.name, handle: s.handle }))}
        user={{ name: session.user.name, email: session.user.email }}
        storefrontUrl={storefrontUrl(handle)}
      />
      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-60 shrink-0 border-r border-[var(--p-border)] bg-[var(--p-nav-bg)] md:block">
          <AdminSidebar handle={handle} />
        </aside>
        <main className="min-w-0 flex-1 overflow-y-auto">
          <Suspense fallback={<PageSkeleton />}>{children}</Suspense>
        </main>
      </div>
    </div>
  );
}

function ShellSkeleton() {
  return (
    <div className="flex h-screen flex-col">
      <div className="h-14 bg-[var(--p-topbar-bg)]" />
      <div className="flex flex-1">
        <div className="hidden w-60 bg-[var(--p-nav-bg)] md:block" />
        <div className="flex-1">
          <PageSkeleton />
        </div>
      </div>
    </div>
  );
}

export function PageSkeleton() {
  return (
    <div className="mx-auto max-w-6xl space-y-4 px-6 py-6">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-40 w-full rounded-xl" />
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  );
}
