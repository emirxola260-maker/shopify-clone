import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { getPreferences } from "@/server/modules/online-store";
import { storefrontUrl } from "@/lib/hosts";
import { suspended } from "@/components/suspended";
import { PreferencesForm } from "./preferences-form";

export const metadata = { title: "Preferences" };

export default suspended(async function PreferencesPage({ params }: PageProps<"/store/[handle]/online-store/preferences">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { content: ["read"] });
  const [prefs, canWrite] = await Promise.all([
    getPreferences(store.id),
    requireStore(handle, { content: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  return (
    <PreferencesForm
      handle={handle}
      canWrite={canWrite}
      hasPassword={prefs.hasPassword}
      initialImageUrl={prefs.socialImage?.url ?? null}
      storefrontHost={storefrontUrl(handle).replace(/^https?:\/\//, "")}
      initial={{
        seoTitle: prefs.seoTitle ?? "",
        seoDescription: prefs.seoDescription ?? "",
        socialImageFileId: prefs.socialImageFileId,
        passwordEnabled: prefs.passwordEnabled,
        storefrontPasswordMessage: prefs.storefrontPasswordMessage ?? "",
      }}
    />
  );
});
