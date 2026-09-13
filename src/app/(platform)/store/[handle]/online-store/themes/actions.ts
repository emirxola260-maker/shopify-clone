"use server";

import * as z from "zod";
import { db } from "@/server/db";
import { requireStore } from "@/server/session";
import { updateThemeSettings } from "@/server/modules/theme";
import { sanitizeSettings } from "@/server/modules/theme/validate";
import { THEME_SETTINGS_SCHEMA } from "@/storefront/theme/settings-schema";
import { guarded, type ActionResult } from "@/lib/action";

export async function saveThemeSettingsAction(handle: string, themeId: string, raw: unknown): Promise<ActionResult<void>> {
  return guarded(async () => {
    const { store } = await requireStore(handle, { content: ["write"] });
    const theme = await db.theme.findFirst({ where: { id: z.string().parse(themeId), storeId: store.id } });
    if (!theme) throw Object.assign(new Error("Theme not found"), { name: "UserError" });
    const values = sanitizeSettings(THEME_SETTINGS_SCHEMA, z.record(z.string(), z.unknown()).parse(raw));
    await updateThemeSettings(store.id, theme.id, { ...(theme.settingsData as Record<string, unknown>), ...values });
  });
}
