import { runJobs } from "@/server/jobs";
import { registerAllJobHandlers } from "@/server/jobs/handlers";
import { maintenanceTasks, runMaintenanceTasks } from "@/server/maintenance/tasks";

/**
 * Drains the job queue (emails, webhook retries, scans) after the housekeeping passes listed in
 * src/server/maintenance/tasks.ts — add a pass there, not here. Called by Vercel Cron with
 * "Authorization: Bearer $CRON_SECRET"; also callable manually for local testing.
 *
 * The response keys are contract: `processed` and `failed` from the drain, then one key per
 * maintenance pass (`maintenance`, `webhooks`, `campaignsStarted`, `rateWindowsSwept` today).
 * docs/DEPLOY.md's post-deploy probe and any monitoring read them by name.
 */

/** Seconds the platform gives this function. 60 is the Vercel Hobby ceiling; a paid plan allows 300. */
export const maxDuration = 60;

/** Head-room between the last await and the platform's kill, for the response itself. */
const RESERVE_MS = 5_000;

export async function GET(request: Request) {
  const startedAt = Date.now();
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  // one wall clock for the whole request: the maintenance passes and the drain spend the same
  // budget, so four unbounded awaits can no longer push a 50-second drain past maxDuration
  const deadlineAt = startedAt + maxDuration * 1_000 - RESERVE_MS;
  // registered before the passes, because checkout maintenance kicks a drain of its own via after()
  registerAllJobHandlers();
  const passes = await runMaintenanceTasks(maintenanceTasks, deadlineAt);
  const result = await runJobs({ maxJobs: 200, budgetMs: Math.max(0, deadlineAt - Date.now()) });
  return Response.json({ ...result, ...passes });
}
