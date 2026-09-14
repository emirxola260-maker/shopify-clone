import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { db } from "@/server/db";
import { storefrontUrl } from "@/lib/hosts";
import { policyHandle } from "@/server/modules/menus";
import { suspended } from "@/components/suspended";
import { PoliciesForm } from "./policies-form";
import { POLICY_INFO, POLICY_TYPES, policyTemplate } from "./policy-types";

export const metadata = { title: "Policies" };

export default suspended(async function PoliciesSettingsPage({ params }: PageProps<"/store/[handle]/settings/policies">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const saved = await db.shopPolicy.findMany({ where: { storeId: store.id } });
  const address = [store.address1, store.address2, [store.city, store.provinceCode, store.zip].filter(Boolean).join(" "), store.countryCode].filter((x) => x && x.trim()).join(", ") || null;
  const policies = POLICY_TYPES.map((type) => {
    const row = saved.find((p) => p.type === type);
    return {
      type,
      title: row?.title ?? POLICY_INFO[type].title,
      body: row?.body ?? "",
      url: `${storefrontUrl(handle).replace(/\/$/, "")}/policies/${policyHandle(type)}`,
      template: policyTemplate(type, { name: store.name, email: store.contactEmail ?? store.email, address }),
    };
  });
  // read-only members see the policies; the save action checks write access again
  const canEdit = await requireStore(handle, { settings: ["write"] }).then(
    () => true,
    () => false,
  );
  return <PoliciesForm key={saved.map((p) => p.updatedAt.toISOString()).join()} handle={handle} initial={policies} canEdit={canEdit} />;
});
