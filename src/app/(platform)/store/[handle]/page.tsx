import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { storefrontUrl } from "@/lib/hosts";
import { AdminPage, Card } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Home" };

export default suspended(async function StoreHomePage({ params }: PageProps<"/store/[handle]">) {
  const { handle } = await params;
  const { store, session } = await requireStoreOrRedirect(handle);
  const firstName = session.user.name.split(" ")[0];
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  const setup = [
    { label: "Add your first product", href: `/store/${handle}/products/new`, done: false },
    { label: "Customize your online store", href: `/store/${handle}/online-store/themes`, done: false },
    { label: "Set up shipping rates", href: `/store/${handle}/settings/shipping`, done: false },
    { label: "Set up a payment method", href: `/store/${handle}/settings/payments`, done: false },
    { label: "Add a custom domain", href: `/store/${handle}/settings/domains`, done: false },
  ];

  return (
    <AdminPage
      title={`${greeting}, ${firstName}`}
      subtitle={`Here's what's happening with ${store.name} today.`}
      actions={
        <Button asChild variant="outline" size="sm">
          <a href={storefrontUrl(handle)} target="_blank" rel="noreferrer">
            <ExternalLink className="size-4" /> View your store
          </a>
        </Button>
      }
    >
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Setup guide" className="lg:col-span-2">
          <p className="mb-3 text-sm text-[var(--p-text-subdued)]">Use this guide to get your store up and running.</p>
          <ol className="divide-y divide-[var(--p-border)] rounded-lg border border-[var(--p-border)]">
            {setup.map((step, i) => (
              <li key={step.href} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                <span className="grid size-5 shrink-0 place-items-center rounded-full border border-dashed border-[var(--p-border-strong)] text-[10px] text-[var(--p-text-subdued)]">{i + 1}</span>
                <Link href={step.href} className="flex-1 hover:underline">{step.label}</Link>
              </li>
            ))}
          </ol>
        </Card>
        <div className="space-y-4">
          <Card title="Today">
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div><dt className="text-[var(--p-text-subdued)]">Total sales</dt><dd className="text-lg font-semibold">—</dd></div>
              <div><dt className="text-[var(--p-text-subdued)]">Orders</dt><dd className="text-lg font-semibold">0</dd></div>
              <div><dt className="text-[var(--p-text-subdued)]">Sessions</dt><dd className="text-lg font-semibold">0</dd></div>
              <div><dt className="text-[var(--p-text-subdued)]">Conversion</dt><dd className="text-lg font-semibold">—</dd></div>
            </dl>
          </Card>
          <Card title="Store">
            <p className="text-sm">
              <span className="text-[var(--p-text-subdued)]">Address:</span> {storefrontUrl(handle).replace(/^https?:\/\//, "")}
            </p>
            <p className="text-sm">
              <span className="text-[var(--p-text-subdued)]">Currency:</span> {store.currencyCode}
            </p>
          </Card>
        </div>
      </div>
    </AdminPage>
  );
});
