import { requireStoreOrRedirect } from "@/server/session";
import { ComingSoon } from "@/components/admin/coming-soon";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Gift cards" };

export default suspended(async function GiftCardsPlaceholder({ params }: PageProps<"/store/[handle]/products/gift-cards">) {
  const { handle } = await params;
  await requireStoreOrRedirect(handle);
  return <ComingSoon title="Gift cards" phase={3} />;
});
