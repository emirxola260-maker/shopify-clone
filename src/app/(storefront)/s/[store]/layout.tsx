import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getStoreByHandle } from "@/server/modules/stores";

export async function generateMetadata({ params }: { params: Promise<{ store: string }> }): Promise<Metadata> {
  const { store: handle } = await params;
  const store = await getStoreByHandle(handle);
  return {
    title: { default: store?.name ?? "Store", template: `%s · ${store?.name ?? "Store"}` },
    description: store?.description ?? undefined,
  };
}

export default async function StoreLayout({ children, params }: { children: React.ReactNode; params: Promise<{ store: string }> }) {
  const { store: handle } = await params;
  const store = await getStoreByHandle(handle);
  if (!store) notFound();
  return <>{children}</>;
}
