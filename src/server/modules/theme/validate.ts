import type { BlockData, SectionData, SectionSchema, SettingDef, TemplateData, TemplateKind } from "@/storefront/theme/types";

const MAX_SECTIONS = 30;
const MAX_BLOCKS = 50;

/** Coerce and clamp submitted settings against their schema; unknown keys are dropped. */
export function sanitizeSettings(schema: SettingDef[], raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const s of schema) {
    const v = raw[s.id];
    if (v === undefined) continue;
    if (v === null || v === "") {
      out[s.id] = null;
      continue;
    }
    switch (s.type) {
      case "checkbox":
        out[s.id] = v === true;
        break;
      case "range": {
        const n = Number(v);
        if (Number.isFinite(n)) out[s.id] = Math.min(s.max ?? n, Math.max(s.min ?? n, n));
        break;
      }
      case "color":
        if (typeof v === "string" && /^#[0-9a-f]{3,8}$/i.test(v)) out[s.id] = v;
        break;
      case "select":
      case "font":
        if (typeof v === "string" && (s.options ?? []).some((o) => o.value === v)) out[s.id] = v;
        break;
      case "url":
      case "image":
        if (typeof v === "string" && (/^https?:\/\//i.test(v) || v.startsWith("/"))) out[s.id] = v.slice(0, 2048);
        break;
      default:
        if (typeof v === "string") out[s.id] = v.slice(0, 5000);
    }
  }
  return out;
}

/**
 * Coerce a template document from the editor: unknown section and block types are dropped, as are
 * sections a template may not have, settings are sanitized against their schema and the order
 * lists are deduplicated. What comes out is always safe to store and to render.
 */
export function sanitizeTemplate(schemas: Record<string, SectionSchema>, data: TemplateData, isAllowed: (schema: SectionSchema) => boolean): TemplateData {
  const sections: Record<string, SectionData> = {};
  const order: string[] = [];
  for (const id of data.order) {
    if (order.includes(id) || order.length >= MAX_SECTIONS) continue;
    const section = data.sections[id];
    const schema = section && schemas[section.type];
    if (!section || !schema || !isAllowed(schema)) continue;
    sections[id] = sanitizeSection(schema, section);
    order.push(id);
  }
  return { sections, order };
}

function sanitizeSection(schema: SectionSchema, section: SectionData): SectionData {
  const out: SectionData = { type: section.type, settings: sanitizeSettings(schema.settings, section.settings ?? {}) };
  if (section.disabled) out.disabled = true;
  if (!schema.blocks?.length) return out;
  const max = Math.min(schema.maxBlocks ?? MAX_BLOCKS, MAX_BLOCKS);
  const blocks: Record<string, BlockData> = {};
  const blockOrder: string[] = [];
  for (const id of section.block_order ?? []) {
    if (blockOrder.includes(id) || blockOrder.length >= max) continue;
    const block = section.blocks?.[id];
    const def = block && schema.blocks.find((b) => b.type === block.type);
    if (!block || !def) continue;
    if (def.limit && blockOrder.filter((b) => blocks[b].type === def.type).length >= def.limit) continue;
    blocks[id] = { type: block.type, settings: sanitizeSettings(def.settings, block.settings ?? {}), ...(block.disabled ? { disabled: true } : {}) };
    blockOrder.push(id);
  }
  out.blocks = blocks;
  out.block_order = blockOrder;
  return out;
}

/** Whether a merchant may add this section to a template of `kind`, or to a section group. */
export function sectionAllowedOn(schema: SectionSchema, target: { kind: "template"; template: TemplateKind } | { kind: "group"; group: "header" | "footer" }) {
  if (target.kind === "group") return schema.enabledOn === target.group;
  if (!schema.enabledOn) return true;
  if (typeof schema.enabledOn === "string") return false;
  return schema.enabledOn.includes(target.template);
}
