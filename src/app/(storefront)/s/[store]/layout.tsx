import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { getStoreByHandle } from "@/server/modules/stores";

export async function generateMetadata({ params }: LayoutProps<"/s/[store]">): Promise<Metadata> {
  const { store: handle } = await params;
  const store = await getStoreByHandle(handle);
  return {
    title: { default: store?.name ?? "Store", template: `%s · ${store?.name ?? "Store"}` },
    description: store?.description ?? undefined,
  };
}

export default function StoreLayout({ children, params }: LayoutProps<"/s/[store]">) {
  return (
    <Suspense fallback={null}>
      <StoreGate params={params}>{children}</StoreGate>
    </Suspense>
  );
}

async function StoreGate({ params, children }: Pick<LayoutProps<"/s/[store]">, "params" | "children">) {
  const { store: handle } = await params;
  const store = await getStoreByHandle(handle);
  if (!store) notFound();
  return <>{children}</>;
}
