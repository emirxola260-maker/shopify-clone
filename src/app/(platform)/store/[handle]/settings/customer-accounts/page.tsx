import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { db } from "@/server/db";
import { storefrontUrl } from "@/lib/hosts";
import { suspended } from "@/components/suspended";
import { CustomerAccountsForm } from "./customer-accounts-form";

export const metadata = { title: "Customer accounts" };

export default suspended(async function CustomerAccountsSettingsPage({ params }: PageProps<"/store/[handle]/settings/customer-accounts">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const canEdit = await requireStore(handle, { settings: ["write"] }).then(
    () => true,
    () => false,
  );
  const [withAccount, total] = await Promise.all([db.customer.count({ where: { storeId: store.id, userId: { not: null } } }), db.customer.count({ where: { storeId: store.id } })]);
  return (
    <CustomerAccountsForm
      key={`${store.customerAccounts}:${store.updatedAt.toISOString()}`}
      handle={handle}
      initial={store.customerAccounts}
      canEdit={canEdit}
      accountUrl={`${storefrontUrl(handle).replace(/\/$/, "")}/account`}
      stats={{ withAccount, total }}
    />
  );
});
