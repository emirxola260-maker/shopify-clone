/**
 * Namespace, key and type-handle rules for custom data. Pure: shared by the admin forms (for
 * inline errors) and the services (which enforce them).
 */

/** Lower-case letters, digits, "_" and "-", 2 to 64 characters. */
export const IDENTIFIER_PATTERN = /^[a-z0-9_-]{2,64}$/;

/** Namespace used when the merchant doesn't pick one. */
export const DEFAULT_NAMESPACE = "custom";

/** Namespaces the platform keeps for itself. */
export const RESERVED_NAMESPACES = new Set(["shopify"]);

function identifierError(label: string, value: string): string | null {
  if (!value) return `${label} is required`;
  if (value.length < 2 || value.length > 64) return `${label} must be 2 to 64 characters`;
  if (value !== value.toLowerCase()) return `${label} must be lower case`;
  if (!IDENTIFIER_PATTERN.test(value)) return `${label} can only contain letters, numbers, underscores and hyphens`;
  return null;
}

export function namespaceError(namespace: string): string | null {
  const error = identifierError("Namespace", namespace);
  if (error) return error;
  if (RESERVED_NAMESPACES.has(namespace)) return `The "${namespace}" namespace is reserved`;
  return null;
}

export function keyError(key: string): string | null {
  return identifierError("Key", key);
}

/** Metaobject type handles and metaobject field keys follow the same rule as metafield keys. */
export function typeHandleError(type: string): string | null {
  const error = identifierError("Type", type);
  if (error) return error;
  if (RESERVED_NAMESPACES.has(type)) return `The "${type}" type is reserved`;
  return null;
}

export function fieldKeyError(key: string): string | null {
  return identifierError("Key", key);
}

/** "Care guide" → "care_guide" (empty when nothing usable is left). */
export function suggestKey(name: string): string {
  const key = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64)
    .replace(/_+$/g, "");
  return key.length >= 2 ? key : "";
}

/** "custom.care_guide" → { namespace: "custom", key: "care_guide" } (split at the first dot). */
export function splitIdentifier(full: string): { namespace: string; key: string } {
  const i = full.indexOf(".");
  if (i < 0) return { namespace: "", key: full };
  return { namespace: full.slice(0, i), key: full.slice(i + 1) };
}

export const joinIdentifier = (namespace: string, key: string) => `${namespace}.${key}`;
