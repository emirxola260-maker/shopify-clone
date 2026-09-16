import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { listDomains } from "@/server/modules/domains";
import { storefrontUrl } from "@/lib/hosts";
import { suspended } from "@/components/suspended";
import { DomainsManager, type DomainRow } from "./domains-manager";

export const metadata = { title: "Domains" };

export default suspended(async function DomainsSettingsPage({ params }: PageProps<"/store/[handle]/settings/domains">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const [domains, canWrite] = await Promise.all([
    listDomains(store.id),
    requireStore(handle, { settings: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  const rows: DomainRow[] = domains.map((d) => ({
    id: d.id,
    host: d.host,
    isPrimary: d.isPrimary,
    redirectToPrimary: d.redirectToPrimary,
    status: d.verificationStatus,
    records: d.records,
  }));
  return <DomainsManager handle={handle} domains={rows} subdomain={storefrontUrl(handle).replace(/^https?:\/\//, "").replace(/\/$/, "")} canWrite={canWrite} />;
});
