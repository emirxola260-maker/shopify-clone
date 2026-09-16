import "server-only";
import { after } from "next/server";

/**
 * Drain the queue once the current response is sent, but only when something was actually queued —
 * an unsubscribed store must pay nothing after commit either.
 *
 * This repeats the body of src/server/jobs/kick.ts rather than calling it, on purpose: the job
 * handlers import the collections and notifications modules, which are themselves emission sites,
 * so a static import of the kick from those modules would close a cycle. Loading the runner inside
 * the after() callback keeps the module graph one-way.
 */
export function kickWebhooks(queued: number) {
  if (queued <= 0) return;
  try {
    after(async () => {
      const [{ runJobs }, { registerAllJobHandlers }] = await Promise.all([import("@/server/jobs"), import("@/server/jobs/handlers")]);
      registerAllJobHandlers();
      await runJobs({ maxJobs: 20, budgetMs: 15_000 });
    });
  } catch {
    // outside a request scope (scripts, tests, the job runner itself): the cron pass delivers
  }
}
