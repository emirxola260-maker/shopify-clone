import { requireStoreOrRedirect } from "@/server/session";
import { storefrontUrl } from "@/lib/hosts";
import { suspended } from "@/components/suspended";
import { PageForm } from "../page-form";

export const metadata = { title: "Add page" };

export default suspended(async function NewPagePage({ params }: PageProps<"/store/[handle]/online-store/pages/new">) {
  const { handle } = await params;
  await requireStoreOrRedirect(handle, { content: ["write"] });
  return (
    <PageForm
      handle={handle}
      pageId={null}
      canWrite
      storefrontBase={storefrontUrl(handle).replace(/\/$/, "")}
      initial={{ title: "", handle: "", body: "", isPublished: true, seoTitle: "", seoDescription: "" }}
    />
  );
});
