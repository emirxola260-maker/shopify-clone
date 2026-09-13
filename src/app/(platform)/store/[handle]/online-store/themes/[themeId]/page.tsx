import { notFound } from "next/navigation";
import { db } from "@/server/db";
import { requireStoreOrRedirect } from "@/server/session";
import { suspended } from "@/components/suspended";
import { storefrontUrl } from "@/lib/hosts";
import { ThemeSettingsEditor } from "./theme-settings-editor";

export const metadata = { title: "Theme settings" };

export default suspended(async function ThemeSettingsPage({ params }: PageProps<"/store/[handle]/online-store/themes/[themeId]">) {
  const { handle, themeId } = await params;
  const { store } = await requireStoreOrRedirect(handle, { content: ["read"] });
  const [theme, collections, menus] = await Promise.all([
    db.theme.findFirst({ where: { id: themeId, storeId: store.id } }),
    db.collection.findMany({ where: { storeId: store.id }, select: { id: true, title: true }, orderBy: { title: "asc" } }),
    db.menu.findMany({ where: { storeId: store.id }, select: { handle: true, title: true }, orderBy: { title: "asc" } }),
  ]);
  if (!theme) notFound();
  return (
    <ThemeSettingsEditor
      key={theme.updatedAt.toISOString()}
      handle={handle}
      themeId={theme.id}
      themeName={theme.name}
      previewUrl={storefrontUrl(handle)}
      initial={theme.settingsData as Record<string, unknown>}
      resources={{ storeHandle: handle, collections, menus }}
    />
  );
});
