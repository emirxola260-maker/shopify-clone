import { requireStoreOrRedirect } from "@/server/session";
import { newProductInput } from "@/server/modules/products";
import { suspended } from "@/components/suspended";
import { ProductForm } from "../product-form";
import { loadEditorContext } from "../editor-data";

export const metadata = { title: "Add product" };

export default suspended(async function NewProductPage({ params }: PageProps<"/store/[handle]/products/new">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { products: ["write"] });
  const [initial, ctx] = await Promise.all([newProductInput(store.id), loadEditorContext(store.id, handle)]);
  return <ProductForm handle={handle} currency={store.currencyCode} productId={null} initial={initial} initialMedia={[]} smartCollections={[]} {...ctx} />;
});
