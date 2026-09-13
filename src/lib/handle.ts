/** Shopify-style handle: lowercase, hyphenated, ASCII. */
export function toHandle(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
}

export const RESERVED_HANDLES = new Set([
  "www", "admin", "api", "app", "mail", "smtp", "ftp", "s", "d", "store", "stores", "login", "signup", "static", "assets", "cdn", "shop", "checkout",
]);

export function isValidStoreHandle(handle: string) {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])$/.test(handle) && !RESERVED_HANDLES.has(handle);
}
