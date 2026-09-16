/**
 * Definition validations. Stored on MetafieldDefinition.validations / MetaobjectFieldDefinition
 * .validations as a JSON array of { name, value } with string values; used here as a map.
 */

export const VALIDATION_NAMES = [
  "min",
  "max",
  "regex",
  "choices",
  "maxPrecision",
  "fileTypes",
  "metaobjectDefinitionId",
  "listMin",
  "listMax",
  "scaleMin",
  "scaleMax",
] as const;

export type ValidationName = (typeof VALIDATION_NAMES)[number];
export type ValidationEntry = { name: ValidationName; value: string };
export type ValidationMap = Partial<Record<ValidationName, string>>;

const NAMES = new Set<string>(VALIDATION_NAMES);
export const isValidationName = (name: string): name is ValidationName => NAMES.has(name);

/** Tolerant read of the stored JSON (unknown names and non-string values are dropped). */
export function toValidationMap(raw: unknown): ValidationMap {
  const map: ValidationMap = {};
  if (!Array.isArray(raw)) return map;
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const { name, value } = item as { name?: unknown; value?: unknown };
    if (typeof name === "string" && isValidationName(name) && typeof value === "string" && value !== "") map[name] = value;
  }
  return map;
}

/** Map → stored array, in a stable order, skipping empty values. */
export function toValidationList(map: ValidationMap): ValidationEntry[] {
  return VALIDATION_NAMES.filter((name) => map[name] != null && map[name] !== "").map((name) => ({ name, value: map[name] as string }));
}

/** File kinds a file reference can be limited to (MediaFile.mediaContentType). */
export const FILE_TYPE_OPTIONS = [
  { value: "IMAGE", label: "Images" },
  { value: "VIDEO", label: "Videos" },
] as const;
export type FileTypeOption = (typeof FILE_TYPE_OPTIONS)[number]["value"];

/** Longest pattern accepted for a regex validation. */
export const REGEX_MAX_LENGTH = 200;

/**
 * Patterns run on the server against merchant input, so refuse the shapes that can backtrack
 * catastrophically: a repeated group that itself repeats or alternates ("(a+)+", "(\w*)*",
 * "(a|ab)*") and backreferences. Returns a readable error or null.
 */
export function regexError(pattern: string): string | null {
  if (!pattern) return "Enter a pattern";
  if (pattern.length > REGEX_MAX_LENGTH) return `Patterns can be at most ${REGEX_MAX_LENGTH} characters`;
  try {
    new RegExp(pattern);
  } catch {
    return "This isn't a valid regular expression";
  }
  if (/\\[1-9]|\\k</.test(pattern)) return "Backreferences aren't supported in patterns";
  if (hasRiskyRepetition(pattern)) return "Repeating a group that repeats or has alternatives, like (a+)+ or (a|b)*, isn't supported";
  return null;
}

/** Scan for a quantified group that contains a quantifier or an alternation. */
function hasRiskyRepetition(pattern: string): boolean {
  const stack: { repeats: boolean; alternates: boolean }[] = [];
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (inClass) {
      if (c === "]") inClass = false;
      continue;
    }
    const top = stack[stack.length - 1];
    if (c === "[") inClass = true;
    else if (c === "(") stack.push({ repeats: false, alternates: false });
    else if (c === "|") {
      if (top) top.alternates = true;
    } else if (c === "*" || c === "+" || c === "{") {
      if (top) top.repeats = true;
    } else if (c === ")") {
      const group = stack.pop() ?? { repeats: false, alternates: false };
      const next = pattern[i + 1];
      // "?" only makes the group optional, which can't blow up on its own
      const repeated = next === "*" || next === "+" || next === "{";
      if (repeated && (group.repeats || group.alternates)) return true;
      const parent = stack[stack.length - 1];
      if (parent && (group.repeats || repeated)) parent.repeats = true;
    }
  }
  return false;
}
