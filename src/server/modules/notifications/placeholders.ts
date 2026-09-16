/**
 * {{placeholder}} handling for merchant-edited notification text (Settings › Notifications).
 *
 * Pure and framework-free: the editor uses it for its live subject preview and inline errors, the
 * save action to refuse bad templates, and the sender to fill them in. The syntax is deliberately
 * tiny: `{{ name }}` (spaces inside the braces are allowed), lowercase names only, no filters, no
 * logic. Values are inserted as plain text in a single pass, so a value that itself contains
 * "{{…}}" is never expanded again, and HTML in a value stays text wherever it ends up.
 */

export type PlaceholderValues = Readonly<Record<string, string | number | null | undefined>>;

/** Anything between a pair of double braces that has no brace inside. */
const TOKEN = /\{\{([^{}]*)\}\}/g;
const NAME = /^[a-z][a-z0-9_]*$/;

/** The names used in `text` (trimmed, in order of appearance, duplicates kept). */
export function placeholderNames(text: string): string[] {
  return Array.from(text.matchAll(TOKEN), (m) => m[1].trim());
}

/** "{{a}}, {{b}}" for messages. */
export function placeholderList(names: readonly string[]): string {
  return names.map((n) => `{{${n}}}`).join(", ");
}

/**
 * The first problem with a merchant template, or null when every placeholder in it is one of
 * `allowed`. Stray double braces ("{{order_name}" or "order_name}}") are refused too, since they
 * are almost always a typo that would otherwise reach customers verbatim.
 */
export function templateProblem(text: string, allowed: readonly string[]): string | null {
  for (const m of text.matchAll(TOKEN)) {
    const name = m[1].trim();
    if (!name) return "Remove the empty placeholder {{}} or add a name inside it.";
    if (!NAME.test(name) || !allowed.includes(name)) {
      const shown = name.length > 40 ? `${name.slice(0, 40)}…` : name;
      return allowed.length
        ? `{{${shown}}} isn't a placeholder you can use here. Use one of: ${placeholderList(allowed)}.`
        : `{{${shown}}} isn't a placeholder you can use here. This notification has no placeholders.`;
    }
  }
  const rest = text.replace(TOKEN, "");
  if (rest.includes("{{") || rest.includes("}}")) return "Placeholders need two braces on each side, like {{order_name}}.";
  return null;
}

/**
 * Fill in the known placeholders of `text`. Unknown names are left as they are (saved templates
 * are validated, so that only happens to text that never went through templateProblem).
 * Only own keys of `values` count: "{{constructor}}" never reaches Object.prototype.
 */
export function interpolate(text: string, values: PlaceholderValues): string {
  return text.replace(TOKEN, (whole, inner: string) => {
    const name = inner.trim();
    if (!NAME.test(name) || !Object.prototype.hasOwnProperty.call(values, name)) return whole;
    const value = values[name];
    return value == null ? "" : String(value);
  });
}

/** A subject line is one line: collapse whitespace (line breaks included) and trim. */
export function cleanSubject(subject: string): string {
  return subject.replace(/\s+/g, " ").trim();
}

/**
 * Intro text as stored and rendered: Unix line breaks, no trailing spaces on a line, at most one
 * blank line between paragraphs, trimmed. Empty text becomes null (no intro).
 */
export function cleanIntro(text: string | null | undefined): string | null {
  if (!text) return null;
  const cleaned = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t\u00a0]+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleaned || null;
}
