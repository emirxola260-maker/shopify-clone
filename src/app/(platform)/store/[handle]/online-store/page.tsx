import { redirect } from "next/navigation";
import { suspended } from "@/components/suspended";

export default suspended(async function OnlineStoreIndex({ params }: PageProps<"/store/[handle]/online-store">) {
  const { handle } = await params;
  redirect(`/store/${handle}/online-store/themes`);
}, null);
