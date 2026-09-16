import { notFound } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { getCollectionForEdit } from "@/server/modules/collections";
import { MetafieldsCard } from "@/components/admin/metafields/metafields-card";
import { loadMetafieldCard } from "@/server/modules/metafields/card";
import { suspended } from "@/components/suspended";
import { storefrontUrl } from "@/lib/hosts";
import { CollectionForm } from "../collection-form";

export const metadata = { title: "Edit collection" };

export default suspended(async function EditCollectionPage({ params }: PageProps<"/store/[handle]/products/collections/[id]">) {
  const { handle, id } = await params;
  const { store } = await requireStoreOrRedirect(handle, { products: ["read"] });
  const c = await getCollectionForEdit(store.id, id);
  if (!c) notFound();
  const metafields = await loadMetafieldCard(store.id, "COLLECTION", c.id);
  return (
    <CollectionForm
      key={JSON.stringify(c.input) + c.productsCount}
      handle={handle}
      currency={store.currencyCode}
      collectionId={c.id}
      storefrontUrl={storefrontUrl(handle)}
      initial={c.input}
      initialImageUrl={c.imageUrl}
      initialProducts={c.products}
      productsCount={c.productsCount}
      metafields={
        <MetafieldsCard
          handle={handle}
          ownerType="COLLECTION"
          ownerId={c.id}
          fields={metafields}
          currency={store.currencyCode}
          canWrite
          settingsHref={`/store/${handle}/settings/custom-data/collections`}
        />
      }
    />
  );
});
