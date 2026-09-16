"use server";

import * as z from "zod";
import { db } from "@/server/db";
import { requireStore } from "@/server/session";
import { updateThemeSettings } from "@/server/modules/theme";
import { deleteTheme, discardDraft, duplicateTheme, publishDraft, publishTheme, renameTheme, saveDraft, saveDraftSettings } from "@/server/modules/theme/editor";
import { sanitizeSettings } from "@/server/modules/theme/validate";
import { editorTargetSchema, templateDataSchema, themeNameSchema } from "@/lib/schemas/theme";
import { THEME_SETTINGS_SCHEMA } from "@/storefront/theme/settings-schema";
import type { TemplateData } from "@/storefront/theme/types";
import { fail, guarded, UserError, type ActionResult } from "@/lib/action";

/** Online Store › Themes. Every action needs content:write on the store that owns the theme. */

const themeIdSchema = z.string().trim().min(1).max(64);

async function editor(handle: string, themeId: unknown) {
  const id = themeIdSchema.safeParse(themeId);
  if (!id.success) throw new UserError("Theme not found");
  const { store, session } = await requireStore(handle, { content: ["write"] });
  const theme = await db.theme.findFirst({ where: { id: id.data, storeId: store.id }, select: { id: true } });
  if (!theme) throw new UserError("Theme not found");
  return { store, session, themeId: theme.id };
}

/** Save the whole theme settings of a published theme (Themes list → the settings form). */
export async function saveThemeSettingsAction(handle: string, themeId: string, raw: unknown): Promise<ActionResult<void>> {
  return guarded(async () => {
    const { store, themeId: id } = await editor(handle, themeId);
    const theme = await db.theme.findFirstOrThrow({ where: { id, storeId: store.id } });
    const values = sanitizeSettings(THEME_SETTINGS_SCHEMA, z.record(z.string(), z.unknown()).parse(raw));
    await updateThemeSettings(store.id, id, { ...(theme.settingsData as Record<string, unknown>), ...values });
  });
}

/** Store one edited template or section group as the theme's draft. */
export async function saveDraftAction(handle: string, themeId: string, rawTarget: unknown, rawData: unknown): Promise<ActionResult<TemplateData>> {
  const target = editorTargetSchema.safeParse(rawTarget);
  if (!target.success) return fail("That part of the theme can't be edited");
  const data = templateDataSchema.safeParse(rawData);
  if (!data.success) return fail("Those changes couldn't be read. Reload the editor and try again.");
  return guarded(async () => {
    const { store, themeId: id } = await editor(handle, themeId);
    return saveDraft(store.id, id, target.data, data.data as TemplateData);
  });
}

/** Store edited theme settings as the draft. */
export async function saveDraftSettingsAction(handle: string, themeId: string, raw: unknown): Promise<ActionResult<Record<string, unknown>>> {
  const values = z.record(z.string().max(64), z.unknown()).safeParse(raw);
  if (!values.success) return fail("Those settings couldn't be read");
  return guarded(async () => {
    const { store, themeId: id } = await editor(handle, themeId);
    return saveDraftSettings(store.id, id, values.data);
  });
}

/** Put the draft on the storefront. */
export async function publishThemeAction(handle: string, themeId: string): Promise<ActionResult<{ changed: number }>> {
  return guarded(async () => {
    const { store, session, themeId: id } = await editor(handle, themeId);
    return publishDraft(store.id, id, { id: session.user.id, name: session.user.name });
  });
}

/** Throw the draft away. */
export async function discardDraftAction(handle: string, themeId: string): Promise<ActionResult<void>> {
  return guarded(async () => {
    const { store, themeId: id } = await editor(handle, themeId);
    await discardDraft(store.id, id);
  });
}

/** Copy a theme so it can be changed without touching the live one. */
export async function duplicateThemeAction(handle: string, themeId: string): Promise<ActionResult<{ id: string; name: string }>> {
  return guarded(async () => {
    const { store, session, themeId: id } = await editor(handle, themeId);
    const copy = await duplicateTheme(store.id, id, { id: session.user.id, name: session.user.name });
    return { id: copy.id, name: copy.name };
  });
}

/** Make a theme the one the storefront serves. */
export async function publishThemeLiveAction(handle: string, themeId: string): Promise<ActionResult<{ name: string }>> {
  return guarded(async () => {
    const { store, session, themeId: id } = await editor(handle, themeId);
    const theme = await publishTheme(store.id, id, { id: session.user.id, name: session.user.name });
    return { name: theme.name };
  });
}

export async function renameThemeAction(handle: string, themeId: string, rawName: unknown): Promise<ActionResult<{ name: string }>> {
  const name = themeNameSchema.safeParse(rawName);
  if (!name.success) return fail(name.error.issues[0]?.message ?? "Name your theme");
  return guarded(async () => {
    const { store, themeId: id } = await editor(handle, themeId);
    const theme = await renameTheme(store.id, id, name.data);
    return { name: theme.name };
  });
}

export async function deleteThemeAction(handle: string, themeId: string): Promise<ActionResult<{ name: string }>> {
  return guarded(async () => {
    const { store, session, themeId: id } = await editor(handle, themeId);
    return deleteTheme(store.id, id, { id: session.user.id, name: session.user.name });
  });
}
