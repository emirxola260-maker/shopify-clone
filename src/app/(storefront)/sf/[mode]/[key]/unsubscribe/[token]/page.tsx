import { notFound } from "next/navigation";
import { resolveStorefront } from "@/server/storefront/context";
import { unsubscribeTarget, verifyUnsubscribeToken } from "@/server/modules/campaigns/unsubscribe";
import { UnsubscribePanel } from "@/storefront/marketing/unsubscribe-panel";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Email preferences", robots: { index: false } };

/**
 * The unsubscribe link in every campaign's footer.
 *
 * It sits directly under [key], beside /password and /checkouts — outside both the (shop) and
 * (checkout) groups — and resolves the storefront with `allowLocked: true`, the same escape the
 * password page takes. A store that has closed its storefront must still be able to honour an
 * unsubscribe, and this page renders nothing of the catalogue, so allowLocked leaks nothing the
 * curtain protects.
 *
 * A token that does not verify, one minted for another store, or one naming a customer who is gone
 * is a 404 — identical in all three cases, so a guessed token never reveals whether it named
 * somebody. The page asks before it acts; see UnsubscribePanel for why that matters.
 */
export default suspended(async function UnsubscribePage({ params }: PageProps<"/sf/[mode]/[key]/unsubscribe/[token]">) {
  const { token } = await params;
  const sf = await resolveStorefront(params, { allowLocked: true });
  const claim = verifyUnsubscribeToken(token);
  if (!claim || claim.storeId !== sf.store.id) notFound();
  const target = await unsubscribeTarget(sf.store.id, claim);
  if (!target) notFound();

  return <UnsubscribePanel token={token} email={target.email} storeName={sf.store.name} campaignTitle={target.campaignTitle} subscribed={target.subscribed} />;
}, null);
