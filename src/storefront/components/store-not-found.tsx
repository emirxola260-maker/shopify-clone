"use client";

import Link from "next/link";
import { useStorefront } from "@/storefront/context";

export function StoreNotFound() {
  const { href } = useStorefront();
  return (
    <div className="mx-auto max-w-xl px-5 py-24 text-center">
      <p className="text-sm uppercase tracking-[0.3em] opacity-60">404</p>
      <h1 className="sf-heading mt-4 text-4xl">Page not found</h1>
      <Link href={href("/collections/all")} className="sf-button mt-8">Continue shopping</Link>
    </div>
  );
}
