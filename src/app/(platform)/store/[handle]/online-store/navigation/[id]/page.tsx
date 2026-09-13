import { notFound } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { getMenuForEdit } from "@/server/modules/menus";
import { db } from "@/server/db";
import { suspended } from "@/components/suspended";
import { MenuEditor } from "../menu-editor";

export const metadata = { title: "Menu" };

export default suspended(async function MenuPage({ params }: PageProps<"/store/[handle]/online-store/navigation/[id]">) {
  const { handle, id } = await params;
  const { store } = await requireStoreOrRedirect(handle, { content: ["read"] });
  const [menu, collections, products] = await Promise.all([
    id === "new" ? Promise.resolve(null) : getMenuForEdit(store.id, id),
    db.collection.findMany({ where: { storeId: store.id }, select: { id: true, title: true }, orderBy: { title: "asc" } }),
    db.product.findMany({ where: { storeId: store.id, status: { not: "ARCHIVED" } }, select: { id: true, title: true }, orderBy: { title: "asc" }, take: 500 }),
  ]);
  if (id !== "new" && !menu) notFound();
  return (
    <MenuEditor
      key={id}
      handle={handle}
      menuId={menu?.id ?? null}
      isDefault={menu?.isDefault ?? false}
      initial={menu?.input ?? { title: "", handle: "", items: [] }}
      collections={collections}
      products={products}
    />
  );
});
