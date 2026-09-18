import { checkEnv } from "@/lib/env";

/**
 * Runs once per server instance, before the first request is served
 * (node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/instrumentation.md).
 *
 * All it does is read the environment out loud. The failures it catches are the ones nothing else
 * reports: a missing ROOT_DOMAIN renders every page of the platform as an unknown storefront, and a
 * missing signing secret silently derives itself from BETTER_AUTH_SECRET until that is rotated.
 * Both look like a working deployment until somebody tries to use it.
 */
export async function register() {
  // the edge copy of this hook has no env to check and no console worth writing to
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { fatal, warnings } = checkEnv(process.env);
  for (const warning of warnings) console.warn(`[env] ${warning}`);
  for (const problem of fatal) console.error(`[env] ${problem}`);
  if (fatal.length === 0) return;

  // Under the test runner this is not a deployment, so the report stays a message rather than a
  // throw. The NEXT_PHASE arm is belt and braces and nothing more: this Next skips the hook during
  // a production build altogether (registerInstrumentation in
  // node_modules/next/dist/server/lib/router-utils/instrumentation-globals.external.js returns
  // early on phase-production-build), so `next build` reports nothing at all and a misconfigured
  // deployment fails when its server boots, not when it is built.
  const rehearsal = process.env.NEXT_PHASE === "phase-production-build" || process.env.NODE_ENV === "test" || Boolean(process.env.VITEST);
  if (rehearsal) {
    console.error(`[env] ${fatal.length} problem(s) above would stop a server from starting.`);
    return;
  }
  throw new Error(`Refusing to start: ${fatal.join(" ")}`);
}
