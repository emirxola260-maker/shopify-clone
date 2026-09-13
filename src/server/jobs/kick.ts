import "server-only";
import { after } from "next/server";
import { runJobs } from "./index";
import { registerAllJobHandlers } from "./handlers";

/**
 * Process queued jobs right after the current response is sent, so emails go out
 * immediately without waiting for the cron backstop. Safe to call many times.
 */
export function kickJobs() {
  try {
    after(async () => {
      registerAllJobHandlers();
      await runJobs({ maxJobs: 20, budgetMs: 15_000 });
    });
  } catch {
    // outside a request scope (scripts/tests): nothing to do
  }
}
