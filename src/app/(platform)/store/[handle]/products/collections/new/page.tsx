import { requireStoreOrRedirect } from "@/server/session";
import { suspended } from "@/components/suspended";
import { storefrontUrl } from "@/lib/hosts";
import { CollectionForm } from "../collection-form";

export const metadata = { title: "Create collection" };

export default suspended(async function NewCollectionPage({ params }: PageProps<"/store/[handle]/products/collections/new">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { products: ["write"] });
  return (
    <CollectionForm
      handle={handle}
      currency={store.currencyCode}
      collectionId={null}
      storefrontUrl={storefrontUrl(handle)}
      initial={{ title: "", handle: "", descriptionHtml: "", imageFileId: null, sortOrder: "BEST_SELLING", templateSuffix: null, seoTitle: null, seoDescription: null, published: true, type: "SMART", appliedDisjunctively: false, rules: [{ column: "TAG", relation: "EQUALS", condition: "" }], productIds: [] }}
      initialImageUrl={null}
      initialProducts={[]}
      productsCount={0}
    />
  );
});
