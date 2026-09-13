import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { invalidate, tags } from "@/server/cache";
import { DEFAULT_SECTION_GROUPS, DEFAULT_TEMPLATES, DEFAULT_THEME, DEFAULT_THEME_SETTINGS } from "@/storefront/theme/defaults";
import type { TemplateData, TemplateKind, ThemeSettings } from "@/storefront/theme/types";

type Tx = Prisma.TransactionClient;

/** Install the default theme as the store's published (MAIN) theme. */
export async function installDefaultTheme(tx: Tx, storeId: string) {
  const theme = await tx.theme.create({
    data: { storeId, name: DEFAULT_THEME.name, role: "MAIN", themeKey: DEFAULT_THEME.key, themeVersion: DEFAULT_THEME.version, settingsData: DEFAULT_THEME_SETTINGS as Prisma.InputJsonValue },
  });
  await tx.themeTemplate.createMany({
    data: Object.entries(DEFAULT_TEMPLATES).map(([kind, json]) => ({
      storeId,
      themeId: theme.id,
      templateType: kind as TemplateKind,
      suffix: "",
      sectionsJson: json as unknown as Prisma.InputJsonValue,
    })),
  });
  await tx.themeSectionGroup.createMany({
    data: Object.entries(DEFAULT_SECTION_GROUPS).map(([name, json]) => ({ storeId, themeId: theme.id, name, json: json as unknown as Prisma.InputJsonValue })),
  });
  return theme;
}

export type PublishedTheme = {
  id: string | null;
  name: string;
  settings: ThemeSettings;
  templates: Partial<Record<TemplateKind, TemplateData>>;
  groups: Record<"header" | "footer", TemplateData>;
};

/** Published theme with code defaults filling any missing template or group. */
export async function loadPublishedTheme(storeId: string): Promise<PublishedTheme> {
  const theme = await db.theme.findFirst({ where: { storeId, role: "MAIN" }, include: { templates: { where: { suffix: "" } }, sectionGroups: true } });
  const templates: Partial<Record<TemplateKind, TemplateData>> = { ...DEFAULT_TEMPLATES };
  const groups = { ...DEFAULT_SECTION_GROUPS };
  if (theme) {
    for (const t of theme.templates) templates[t.templateType as TemplateKind] = t.sectionsJson as unknown as TemplateData;
    for (const g of theme.sectionGroups) if (g.name === "header" || g.name === "footer") groups[g.name] = g.json as unknown as TemplateData;
  }
  return {
    id: theme?.id ?? null,
    name: theme?.name ?? DEFAULT_THEME.name,
    settings: (theme?.settingsData as ThemeSettings) ?? {},
    templates,
    groups,
  };
}

export async function updateThemeSettings(storeId: string, themeId: string, settings: ThemeSettings) {
  await db.theme.update({ where: { id: themeId, storeId }, data: { settingsData: settings as Prisma.InputJsonValue } });
  invalidate(tags.theme(storeId));
}

export async function saveTemplate(storeId: string, themeId: string, kind: TemplateKind, json: TemplateData) {
  await db.themeTemplate.upsert({
    where: { themeId_templateType_suffix: { themeId, templateType: kind, suffix: "" } },
    create: { storeId, themeId, templateType: kind, suffix: "", sectionsJson: json as unknown as Prisma.InputJsonValue },
    update: { sectionsJson: json as unknown as Prisma.InputJsonValue },
  });
  invalidate(tags.theme(storeId));
}

export async function saveSectionGroup(storeId: string, themeId: string, name: "header" | "footer", json: TemplateData) {
  await db.themeSectionGroup.upsert({
    where: { themeId_name: { themeId, name } },
    create: { storeId, themeId, name, json: json as unknown as Prisma.InputJsonValue },
    update: { json: json as unknown as Prisma.InputJsonValue },
  });
  invalidate(tags.theme(storeId));
}
