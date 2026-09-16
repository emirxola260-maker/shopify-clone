"use server";

import { cookies } from "next/headers";
import * as z from "zod";
import { db } from "@/server/db";
import { unlockCookieName, unlockToken, verifyStorefrontPassword } from "@/server/modules/online-store";
import { storefrontPasswordSchema } from "@/lib/schemas/online-store";

/** The password page's form: right password, and the visitor is let in for a month. */
export async function unlockStorefrontAction(storeId: unknown, raw: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const id = z.string().min(1).max(64).safeParse(storeId);
  const input = storefrontPasswordSchema.safeParse(raw);
  if (!id.success) return { ok: false, error: "This store can't be opened" };
  if (!input.success) return { ok: false, error: input.error.issues[0]?.message ?? "Enter the password" };
  const store = await db.store.findUnique({ where: { id: id.data }, select: { storefrontPassword: true, passwordEnabled: true } });
  if (!store?.passwordEnabled) return { ok: true };
  if (!verifyStorefrontPassword(store.storefrontPassword, input.data.password)) return { ok: false, error: "That password doesn't match" };
  (await cookies()).set(unlockCookieName(id.data), unlockToken(id.data, store.storefrontPassword), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
  return { ok: true };
}
