import { notFound } from "next/navigation";
import { resolveStorefront } from "@/server/storefront/context";
import { getPolicy } from "@/server/storefront/queries";
import { policyTypeFromHandle } from "@/server/modules/menus";
import { RenderTemplate } from "@/storefront/render";
import { suspended } from "@/components/suspended";

export default suspended(async function PolicyPage({ params }: PageProps<"/sf/[mode]/[key]/policies/[handle]">) {
  const { handle } = await params;
  const sf = await resolveStorefront(params);
  const type = policyTypeFromHandle(handle);
  const policy = type ? await getPolicy(sf.store.id, type) : null;
  if (!policy || !policy.body) notFound();
  return <RenderTemplate kind="PAGE" sf={sf} page={{ html: { title: policy.title, body: policy.body } }} />;
}, null);
