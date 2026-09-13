import { requireStoreOrRedirect } from "@/server/session";
import { ComingSoon, phaseFor, titleFor } from "@/components/admin/coming-soon";
import { suspended } from "@/components/suspended";

export default suspended(async function Placeholder({ params }: PageProps<"/store/[handle]/online-store/[...rest]">) {
  const { handle, rest } = await params;
  await requireStoreOrRedirect(handle);
  return <ComingSoon title={titleFor(rest[0])} phase={phaseFor(rest[0])} />;
});
