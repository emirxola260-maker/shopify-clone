import { notFound } from "next/navigation";
import { getStoreByHandle } from "@/server/modules/stores";
import { suspended } from "@/components/suspended";

export default suspended(async function StorefrontHome({ params }: PageProps<"/s/[store]">) {
  const { store: handle } = await params;
  const store = await getStoreByHandle(handle);
  if (!store) notFound();
  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col items-center justify-center gap-4 p-8 text-center">
      <p className="text-xs uppercase tracking-[0.3em] text-neutral-500">Opening soon</p>
      <h1 className="text-4xl font-semibold tracking-tight sm:text-6xl">{store.name}</h1>
      <p className="max-w-md text-neutral-600">{store.description ?? "This store is being set up. Products, collections and checkout arrive in the next phases."}</p>
    </main>
  );
}, null);
