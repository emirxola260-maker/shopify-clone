import { redirect } from "next/navigation";
import { resolveStorefront } from "@/server/storefront/context";
import { isLocked } from "@/server/storefront/lock";
import { PasswordCurtain } from "@/storefront/password-curtain";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Opening soon", robots: { index: false } };

/** The curtain in front of a store that isn't open yet. Outside the shop chrome, on purpose. */
export default suspended(async function PasswordPage({ params }: PageProps<"/sf/[mode]/[key]/password">) {
  const sf = await resolveStorefront(params, { allowLocked: true });
  if (!(await isLocked(sf.store.id))) redirect(sf.base || "/");
  return <PasswordCurtain sf={sf} />;
}, null);
