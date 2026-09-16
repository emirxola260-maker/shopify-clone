import { notFound } from "next/navigation";
import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { getPage } from "@/server/modules/content";
import { storefrontUrl } from "@/lib/hosts";
import { suspended } from "@/components/suspended";
import { PageForm } from "../page-form";

export const metadata = { title: "Page" };

export default suspended(async function EditPagePage({ params }: PageProps<"/store/[handle]/online-store/pages/[id]">) {
  const { handle, id } = await params;
  if (id.length > 64) notFound();
  const { store } = await requireStoreOrRedirect(handle, { content: ["read"] });
  const [page, canWrite] = await Promise.all([
    getPage(store.id, id),
    requireStore(handle, { content: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  if (!page) notFound();
  return (
    <PageForm
      key={page.updatedAt.toISOString()}
      handle={handle}
      pageId={page.id}
      canWrite={canWrite}
      storefrontBase={storefrontUrl(handle).replace(/\/$/, "")}
      initial={{ title: page.title, handle: page.handle, body: page.body, isPublished: page.isPublished, seoTitle: page.seoTitle ?? "", seoDescription: page.seoDescription ?? "" }}
    />
  );
});
