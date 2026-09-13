import type { SettingDef } from "@/storefront/theme/types";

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
