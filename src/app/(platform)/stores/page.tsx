import Link from "next/link";
import { Plus, Store as StoreIcon } from "lucide-react";
import { requireUserOrRedirect } from "@/server/session";
import { listStoresForUser } from "@/server/modules/stores";
import { storefrontUrl } from "@/lib/hosts";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { SignOutButton } from "@/components/platform/sign-out-button";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Your stores" };

export default suspended(async function StoresPage() {
  const session = await requireUserOrRedirect("/stores");
  const stores = await listStoresForUser(session.user.id);

  return (
    <main className="mx-auto max-w-2xl p-6 sm:p-10">
      <header className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Your stores</h1>
          <p className="text-sm text-[var(--p-text-subdued)]">Signed in as {session.user.email}</p>
        </div>
        <div className="flex items-center gap-2">
          <SignOutButton />
          <Button asChild>
            <Link href="/stores/new">
              <Plus className="size-4" /> Create store
            </Link>
          </Button>
        </div>
      </header>

      {stores.length === 0 ? (
        <div className="p-card flex flex-col items-center gap-3 p-12 text-center">
          <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
            <StoreIcon className="size-6 text-[var(--p-text-subdued)]" />
          </span>
          <h2 className="text-lg font-semibold">Create your first store</h2>
          <p className="max-w-sm text-sm text-[var(--p-text-subdued)]">Each store gets its own admin, products, orders and storefront address.</p>
          <Button asChild>
            <Link href="/stores/new">Create store</Link>
          </Button>
        </div>
      ) : (
        <ul className="p-card divide-y divide-[var(--p-border)]">
          {stores.map(({ store, handle, role }) => (
            <li key={store.id} className="flex items-center justify-between gap-4 p-4">
              <Link href={`/store/${handle}`} className="flex min-w-0 items-center gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-[var(--p-text)] text-sm font-semibold uppercase text-white">
                  {store.name.slice(0, 2)}
                </span>
                <span className="min-w-0">
                  <span className="block truncate font-medium">{store.name}</span>
                  <span className="block truncate text-xs text-[var(--p-text-subdued)]">{storefrontUrl(handle).replace(/^https?:\/\//, "")}</span>
                </span>
              </Link>
              <div className="flex items-center gap-2">
                <Badge variant="secondary" className="capitalize">{role}</Badge>
                <Button asChild variant="outline" size="sm">
                  <Link href={`/store/${handle}`}>Open admin</Link>
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
});
