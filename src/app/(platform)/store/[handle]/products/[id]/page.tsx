import { notFound } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { getProductForEdit } from "@/server/modules/products";
import { suspended } from "@/components/suspended";
import { ProductForm } from "../product-form";
import { loadEditorContext } from "../editor-data";

export const metadata = { title: "Edit product" };

export default suspended(async function EditProductPage({ params }: PageProps<"/store/[handle]/products/[id]">) {
  const { handle, id } = await params;
  const { store } = await requireStoreOrRedirect(handle, { products: ["read"] });
  const [product, ctx] = await Promise.all([getProductForEdit(store.id, id), loadEditorContext(store.id, handle)]);
  if (!product) notFound();
  return (
    <ProductForm
      key={product.updatedAt.toISOString()}
      handle={handle}
      currency={store.currencyCode}
      productId={product.id}
      initial={product.input}
      initialMedia={product.media}
      smartCollections={product.smartCollections}
      {...ctx}
    />
  );
});
