import { notFound } from "next/navigation";
import { db } from "@/server/db";
import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { loadEditor } from "@/server/modules/theme/editor";
import { SECTION_SCHEMAS } from "@/storefront/sections";
import type { TemplateKind } from "@/storefront/theme/types";
import { storefrontUrl } from "@/lib/hosts";
import { suspended } from "@/components/suspended";
import { ThemeEditor } from "./theme-editor";
import type { EditorDocs } from "./types";

export const metadata = { title: "Customize theme" };

export default suspended(async function ThemeEditorPage({ params }: PageProps<"/store/[handle]/online-store/themes/[themeId]">) {
  const { handle, themeId } = await params;
  const { store } = await requireStoreOrRedirect(handle, { content: ["read"] });
  const [editor, collections, menus, canWrite] = await Promise.all([
    loadEditor(store.id, themeId).catch(() => null),
    db.collection.findMany({ where: { storeId: store.id }, select: { id: true, title: true }, orderBy: { title: "asc" } }),
    db.menu.findMany({ where: { storeId: store.id }, select: { handle: true, title: true }, orderBy: { title: "asc" } }),
    requireStore(handle, { content: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  if (!editor) notFound();

  const docs = {
    "group:header": editor.groups.header.draft ?? editor.groups.header.live,
    "group:footer": editor.groups.footer.draft ?? editor.groups.footer.live,
    ...Object.fromEntries(Object.entries(editor.templates).map(([kind, doc]) => [`template:${kind as TemplateKind}`, doc.draft ?? doc.live])),
  } as EditorDocs;

  return (
    <ThemeEditor
      handle={handle}
      themeId={editor.theme.id}
      themeName={editor.theme.name}
      isLive={editor.theme.role === "MAIN"}
      schemas={SECTION_SCHEMAS}
      initialDocs={docs}
      initialSettings={editor.theme.draftSettings ?? editor.theme.settings}
      hasDraft={editor.theme.hasDraft}
      resources={{ storeHandle: handle, collections, menus }}
      storefrontUrl={storefrontUrl(handle)}
      canWrite={canWrite}
    />
  );
}, null);
