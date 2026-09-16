import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { invalidate, tags } from "@/server/cache";
import { SECTION_SCHEMAS } from "@/storefront/sections";
import { DEFAULT_SECTION_GROUPS, DEFAULT_TEMPLATES } from "@/storefront/theme/defaults";
import { THEME_SETTINGS_SCHEMA } from "@/storefront/theme/settings-schema";
import type { TemplateData, TemplateKind, ThemeSettings } from "@/storefront/theme/types";
import { TEMPLATE_KINDS, type EditorTarget } from "@/lib/schemas/theme";
import type { PublishedTheme } from "./index";
import { sanitizeSettings, sanitizeTemplate, sectionAllowedOn } from "./validate";

/**
 * The theme editor works on a draft: every change is written to the draft columns next to the live
 * ones (Theme.draftSettings, ThemeTemplate.draftJson, ThemeSectionGroup.draftJson), the preview
 * renders the draft, and Publish copies the draft over the live data in one transaction. Nothing
 * a merchant does in the editor touches the storefront until then.
 */

export type GroupName = "header" | "footer";

const json = (v: unknown) => v as Prisma.InputJsonValue;
const asTemplate = (v: unknown) => v as unknown as TemplateData;

async function themeOf(storeId: string, themeId: string) {
  const theme = await db.theme.findFirst({ where: { id: themeId, storeId } });
  if (!theme) throw new UserError("Theme not found");
  return theme;
}

/** Live and draft documents of every template and group, plus what the editor needs to describe them. */
export async function loadEditor(storeId: string, themeId: string) {
  const theme = await themeOf(storeId, themeId);
  const [templates, groups] = await Promise.all([
    db.themeTemplate.findMany({ where: { themeId: theme.id, suffix: "" } }),
    db.themeSectionGroup.findMany({ where: { themeId: theme.id } }),
  ]);
  const byKind = new Map(templates.map((t) => [t.templateType as TemplateKind, t]));
  const byGroup = new Map(groups.map((g) => [g.name, g]));
  const templateOf = (kind: TemplateKind) => {
    const row = byKind.get(kind);
    return {
      live: row ? asTemplate(row.sectionsJson) : (DEFAULT_TEMPLATES[kind] ?? { sections: {}, order: [] }),
      draft: row?.draftJson ? asTemplate(row.draftJson) : null,
    };
  };
  const groupOf = (name: GroupName) => {
    const row = byGroup.get(name);
    return { live: row ? asTemplate(row.json) : DEFAULT_SECTION_GROUPS[name], draft: row?.draftJson ? asTemplate(row.draftJson) : null };
  };
  const hasDraft = theme.draftSettings !== null || templates.some((t) => t.draftJson !== null) || groups.some((g) => g.draftJson !== null);
  return {
    theme: {
      id: theme.id,
      name: theme.name,
      role: theme.role,
      settings: (theme.settingsData as ThemeSettings) ?? {},
      draftSettings: (theme.draftSettings as ThemeSettings | null) ?? null,
      draftUpdatedAt: theme.draftUpdatedAt,
      hasDraft,
    },
    templates: Object.fromEntries(TEMPLATE_KINDS.map((kind) => [kind, templateOf(kind)])) as Record<TemplateKind, { live: TemplateData; draft: TemplateData | null }>,
    groups: { header: groupOf("header"), footer: groupOf("footer") },
  };
}

/** What the preview renders: the draft where there is one, the live data everywhere else. */
export async function loadDraftTheme(storeId: string, themeId: string): Promise<PublishedTheme> {
  const editor = await loadEditor(storeId, themeId);
  const templates: Partial<Record<TemplateKind, TemplateData>> = {};
  for (const [kind, doc] of Object.entries(editor.templates)) templates[kind as TemplateKind] = doc.draft ?? doc.live;
  return {
    id: editor.theme.id,
    name: editor.theme.name,
    settings: editor.theme.draftSettings ?? editor.theme.settings,
    templates,
    groups: { header: editor.groups.header.draft ?? editor.groups.header.live, footer: editor.groups.footer.draft ?? editor.groups.footer.live },
  };
}

/** Store one edited document as the draft. Returns what was stored, after sanitizing. */
export async function saveDraft(storeId: string, themeId: string, target: EditorTarget, data: TemplateData) {
  const theme = await themeOf(storeId, themeId);
  const clean = sanitizeTemplate(SECTION_SCHEMAS, data, (schema) => sectionAllowedOn(schema, target));
  if (target.kind === "template") {
    const kind = target.template;
    await db.themeTemplate.upsert({
      where: { themeId_templateType_suffix: { themeId: theme.id, templateType: kind, suffix: "" } },
      create: { storeId, themeId: theme.id, templateType: kind, suffix: "", sectionsJson: json(DEFAULT_TEMPLATES[kind] ?? { sections: {}, order: [] }), draftJson: json(clean) },
      update: { draftJson: json(clean) },
    });
  } else {
    await db.themeSectionGroup.upsert({
      where: { themeId_name: { themeId: theme.id, name: target.group } },
      create: { storeId, themeId: theme.id, name: target.group, json: json(DEFAULT_SECTION_GROUPS[target.group]), draftJson: json(clean) },
      update: { draftJson: json(clean) },
    });
  }
  await db.theme.update({ where: { id: theme.id }, data: { draftUpdatedAt: new Date() } });
  return clean;
}

/** Store edited theme settings as the draft. */
export async function saveDraftSettings(storeId: string, themeId: string, raw: Record<string, unknown>) {
  const theme = await themeOf(storeId, themeId);
  const base = (theme.draftSettings as ThemeSettings | null) ?? (theme.settingsData as ThemeSettings) ?? {};
  const settings = { ...base, ...sanitizeSettings(THEME_SETTINGS_SCHEMA, raw) };
  await db.theme.update({ where: { id: theme.id }, data: { draftSettings: json(settings), draftUpdatedAt: new Date() } });
  return settings;
}

/** Copy the draft over the live theme and clear it. This is what changes the storefront. */
export async function publishDraft(storeId: string, themeId: string, actor: { id: string; name: string } | null = null) {
  const theme = await themeOf(storeId, themeId);
  const changed = await db.$transaction(async (tx) => {
    const [templates, groups] = await Promise.all([
      tx.themeTemplate.findMany({ where: { themeId: theme.id, draftJson: { not: Prisma.DbNull } }, select: { id: true, draftJson: true } }),
      tx.themeSectionGroup.findMany({ where: { themeId: theme.id, draftJson: { not: Prisma.DbNull } }, select: { id: true, draftJson: true } }),
    ]);
    const settings = theme.draftSettings;
    if (!templates.length && !groups.length && settings === null) return 0;
    for (const t of templates) await tx.themeTemplate.update({ where: { id: t.id }, data: { sectionsJson: json(t.draftJson), draftJson: Prisma.DbNull } });
    for (const g of groups) await tx.themeSectionGroup.update({ where: { id: g.id }, data: { json: json(g.draftJson), draftJson: Prisma.DbNull } });
    await tx.theme.update({
      where: { id: theme.id },
      data: { ...(settings === null ? {} : { settingsData: json(settings) }), draftSettings: Prisma.DbNull, draftUpdatedAt: null },
    });
    await tx.event.create({
      data: {
        storeId,
        subjectType: "STORE",
        subjectId: storeId,
        action: "theme_published",
        message: `${actor?.name ?? "Someone"} published changes to the theme “${theme.name}”`,
        userId: actor?.id ?? null,
        attributeToUser: Boolean(actor),
      },
    });
    return templates.length + groups.length + (settings === null ? 0 : 1);
  });
  if (changed) invalidate(tags.theme(storeId));
  return { changed };
}

/** Throw the draft away and go back to what the storefront is serving. */
export async function discardDraft(storeId: string, themeId: string) {
  const theme = await themeOf(storeId, themeId);
  await db.$transaction([
    db.themeTemplate.updateMany({ where: { themeId: theme.id }, data: { draftJson: Prisma.DbNull } }),
    db.themeSectionGroup.updateMany({ where: { themeId: theme.id }, data: { draftJson: Prisma.DbNull } }),
    db.theme.update({ where: { id: theme.id }, data: { draftSettings: Prisma.DbNull, draftUpdatedAt: null } }),
  ]);
}

// ───────────────────────── the theme library ─────────────────────────

/** Every theme of the store: the published one first, then the ones being worked on. */
export async function listThemes(storeId: string) {
  const themes = await db.theme.findMany({
    where: { storeId },
    orderBy: [{ role: "asc" }, { updatedAt: "desc" }],
    include: { templates: { select: { draftJson: true } }, sectionGroups: { select: { draftJson: true } } },
  });
  return themes.map((t) => ({
    id: t.id,
    name: t.name,
    role: t.role,
    version: t.themeVersion,
    updatedAt: t.updatedAt,
    draftUpdatedAt: t.draftUpdatedAt,
    hasDraft: t.draftSettings !== null || t.templates.some((x) => x.draftJson !== null) || t.sectionGroups.some((x) => x.draftJson !== null),
  }));
}

/** Copy a theme, drafts and all, so a merchant can try something without touching the live one. */
export async function duplicateTheme(storeId: string, themeId: string, actor: { id: string; name: string } | null = null) {
  const source = await db.theme.findFirst({ where: { id: themeId, storeId }, include: { templates: true, sectionGroups: true } });
  if (!source) throw new UserError("Theme not found");
  if ((await db.theme.count({ where: { storeId } })) >= 20) throw new UserError("A store can have 20 themes. Delete one you no longer use.");
  const copy = await db.$transaction(async (tx) => {
    const theme = await tx.theme.create({
      data: {
        storeId,
        name: `Copy of ${source.name}`.slice(0, 100),
        role: "UNPUBLISHED",
        themeKey: source.themeKey,
        themeVersion: source.themeVersion,
        settingsData: json(source.draftSettings ?? source.settingsData),
        customCss: source.customCss,
      },
    });
    if (source.templates.length)
      await tx.themeTemplate.createMany({
        data: source.templates.map((t) => ({ storeId, themeId: theme.id, templateType: t.templateType, suffix: t.suffix, name: t.name, sectionsJson: json(t.draftJson ?? t.sectionsJson) })),
      });
    if (source.sectionGroups.length)
      await tx.themeSectionGroup.createMany({ data: source.sectionGroups.map((g) => ({ storeId, themeId: theme.id, name: g.name, json: json(g.draftJson ?? g.json) })) });
    await tx.event.create({
      data: { storeId, subjectType: "STORE", subjectId: storeId, action: "theme_duplicated", message: `${actor?.name ?? "Someone"} duplicated the theme “${source.name}”`, userId: actor?.id ?? null, attributeToUser: Boolean(actor) },
    });
    return theme;
  });
  return copy;
}

/** Make a theme the live one. Its draft comes with it, so publish that first if it matters. */
export async function publishTheme(storeId: string, themeId: string, actor: { id: string; name: string } | null = null) {
  const theme = await db.theme.findFirst({ where: { id: themeId, storeId }, select: { id: true, name: true, role: true } });
  if (!theme) throw new UserError("Theme not found");
  if (theme.role === "MAIN") return theme;
  await db.$transaction([
    db.theme.updateMany({ where: { storeId, role: "MAIN" }, data: { role: "UNPUBLISHED" } }),
    db.theme.update({ where: { id: theme.id }, data: { role: "MAIN" } }),
    db.event.create({
      data: { storeId, subjectType: "STORE", subjectId: storeId, action: "theme_live", message: `${actor?.name ?? "Someone"} made “${theme.name}” the live theme`, userId: actor?.id ?? null, attributeToUser: Boolean(actor) },
    }),
  ]);
  invalidate(tags.theme(storeId));
  return theme;
}

export async function renameTheme(storeId: string, themeId: string, name: string) {
  const theme = await db.theme.findFirst({ where: { id: themeId, storeId }, select: { id: true } });
  if (!theme) throw new UserError("Theme not found");
  return db.theme.update({ where: { id: theme.id }, data: { name } });
}

export async function deleteTheme(storeId: string, themeId: string, actor: { id: string; name: string } | null = null) {
  const theme = await db.theme.findFirst({ where: { id: themeId, storeId }, select: { id: true, name: true, role: true } });
  if (!theme) throw new UserError("Theme not found");
  if (theme.role === "MAIN") throw new UserError("Publish another theme before deleting the live one");
  await db.$transaction([
    db.theme.delete({ where: { id: theme.id } }),
    db.event.create({
      data: { storeId, subjectType: "STORE", subjectId: storeId, action: "theme_deleted", message: `${actor?.name ?? "Someone"} deleted the theme “${theme.name}”`, userId: actor?.id ?? null, attributeToUser: Boolean(actor) },
    }),
  ]);
  return { name: theme.name };
}
