import { config as loadEnv } from "dotenv";

/**
 * Where the E2E suite finds the app: the platform and each store's subdomain storefront,
 * derived from ROOT_DOMAIN in .env.local (the dev server port lives there, not in the specs).
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

export const ROOT_DOMAIN = process.env.ROOT_DOMAIN ?? "localhost:3210";
export const APP_URL = `http://${ROOT_DOMAIN}`;
export const storefrontUrl = (handle: string) => `http://${handle}.${ROOT_DOMAIN}`;
