/**
 * Pure helpers for product options → variants (Shopify semantics).
 * A product has up to 3 options; every variant picks exactly one value per option.
 * A product with no options has a single "Default Title" variant.
 */
export const MAX_OPTIONS = 3;
export const MAX_VARIANTS = 2048;
export const DEFAULT_VARIANT_TITLE = "Default Title";

const KEY_SEPARATOR = "\u001f"; // unit separator: cannot appear in typed option values

export type OptionInput = { name: string; values: string[] };

export function normalizeOptions(options: OptionInput[]): OptionInput[] {
  const seen = new Set<string>();
  const out: OptionInput[] = [];
  for (const o of options) {
    const name = o.name.trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    const valueSeen = new Set<string>();
    const values: string[] = [];
    for (const v of o.values) {
      const t = v.trim();
      if (!t || valueSeen.has(t.toLowerCase())) continue;
      valueSeen.add(t.toLowerCase());
      values.push(t);
    }
    if (values.length === 0) continue;
    seen.add(name.toLowerCase());
    out.push({ name, values });
    if (out.length === MAX_OPTIONS) break;
  }
  return out;
}

/** Cartesian product of option values, in option order (first option varies slowest). */
export function generateCombinations(options: OptionInput[]): string[][] {
  if (options.length === 0) return [[]];
  let combos: string[][] = [[]];
  for (const o of options) {
    const next: string[][] = [];
    for (const c of combos) for (const v of o.values) next.push([...c, v]);
    combos = next;
    if (combos.length > MAX_VARIANTS) throw new Error(`A product can have at most ${MAX_VARIANTS} variants`);
  }
  return combos;
}

export function variantTitle(values: string[]) {
  return values.length === 0 ? DEFAULT_VARIANT_TITLE : values.join(" / ");
}

/** Stable uniqueness key for a combination (case-insensitive). */
export function optionValuesKey(values: string[]) {
  return values.map((v) => v.trim().toLowerCase()).join(KEY_SEPARATOR);
}

/**
 * Reconcile an existing variant list with a new option set: keep variants whose
 * combination still exists (by key), create the missing combinations, drop the rest.
 */
export function reconcileVariants<V extends { optionValues: string[] }>(
  existing: V[],
  options: OptionInput[],
  makeNew: (optionValues: string[]) => V,
): { keep: V[]; create: V[]; remove: V[]; ordered: V[] } {
  const combos = generateCombinations(normalizeOptions(options));
  const byKey = new Map(existing.map((v) => [optionValuesKey(v.optionValues), v]));
  const ordered: V[] = [];
  const keep: V[] = [];
  const create: V[] = [];
  const used = new Set<string>();
  for (const combo of combos) {
    const key = optionValuesKey(combo);
    const hit = byKey.get(key);
    if (hit) {
      keep.push(hit);
      ordered.push(hit);
      used.add(key);
    } else {
      const v = makeNew(combo);
      create.push(v);
      ordered.push(v);
    }
  }
  const remove = existing.filter((v) => !used.has(optionValuesKey(v.optionValues)));
  return { keep, create, remove, ordered };
}
