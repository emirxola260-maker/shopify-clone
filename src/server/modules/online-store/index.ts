import "server-only";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { invalidate, tags } from "@/server/cache";
import { preferencesInputSchema, type PreferencesInput } from "@/lib/schemas/online-store";

/**
 * Online Store › Preferences: what search engines and social networks show for the home page, and
 * the password that keeps a store being built out of sight. The password is stored the way any
 * password should be — salted and hashed — even though it is one a merchant hands out.
 */

const KEYLEN = 32;

export function hashStorefrontPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  return `scrypt:${salt}:${scryptSync(password, salt, KEYLEN).toString("hex")}`;
}

export function verifyStorefrontPassword(stored: string | null, password: string) {
  const [scheme, salt, digest] = (stored ?? "").split(":");
  if (scheme !== "scrypt" || !salt || !digest) return false;
  const expected = Buffer.from(digest, "hex");
  const actual = scryptSync(password, salt, KEYLEN);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** The cookie value that proves a visitor got past the password page; changing the password ends it. */
export const unlockToken = (storeId: string, stored: string | null) => createHash("sha256").update(`shopcraft:unlock:${storeId}:${stored ?? ""}`).digest("hex").slice(0, 32);
export const unlockCookieName = (storeId: string) => `sc_pw_${storeId.replace(/[^a-zA-Z0-9]/g, "")}`;

export async function getPreferences(storeId: string) {
  const store = await db.store.findUniqueOrThrow({
    where: { id: storeId },
    select: {
      seoTitle: true,
      seoDescription: true,
      socialImageFileId: true,
      socialImage: { select: { url: true } },
      passwordEnabled: true,
      storefrontPassword: true,
      storefrontPasswordMessage: true,
    },
  });
  const { storefrontPassword, ...rest } = store;
  return { ...rest, hasPassword: Boolean(storefrontPassword) };
}

export async function savePreferences(storeId: string, raw: PreferencesInput | unknown, actor: { id: string; name: string } | null = null) {
  const input = preferencesInputSchema.parse(raw);
  const current = await db.store.findUniqueOrThrow({ where: { id: storeId }, select: { storefrontPassword: true, passwordEnabled: true } });
  if (input.passwordEnabled && !input.password && !current.storefrontPassword) throw new UserError("Set a password before turning the password page on");
  const image = input.socialImageFileId ? await db.mediaFile.findFirst({ where: { id: input.socialImageFileId, storeId }, select: { id: true } }) : null;
  await db.store.update({
    where: { id: storeId },
    data: {
      seoTitle: input.seoTitle,
      seoDescription: input.seoDescription,
      socialImageFileId: image?.id ?? null,
      passwordEnabled: input.passwordEnabled,
      storefrontPasswordMessage: input.storefrontPasswordMessage,
      ...(input.password ? { storefrontPassword: hashStorefrontPassword(input.password) } : {}),
    },
  });
  if (input.passwordEnabled !== current.passwordEnabled)
    await db.event.create({
      data: {
        storeId,
        subjectType: "STORE",
        subjectId: storeId,
        action: input.passwordEnabled ? "storefront_locked" : "storefront_unlocked",
        message: `${actor?.name ?? "Someone"} turned the password page ${input.passwordEnabled ? "on" : "off"}`,
        userId: actor?.id ?? null,
        attributeToUser: Boolean(actor),
      },
    });
  invalidate(tags.store(storeId), tags.theme(storeId));
}
