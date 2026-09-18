import "server-only";
import { sweepRateWindows } from "@/server/api/rate-limit";
import { scanDueCampaigns } from "@/server/modules/campaigns/send";
import { runCheckoutMaintenance, runStripeEventMaintenance } from "@/server/modules/checkout";
import { runRetentionSweep } from "@/server/modules/maintenance/retention";
import { runWebhookMaintenance } from "@/server/modules/webhooks";

/**
 * The ordered list of housekeeping passes the cron route runs before it drains the job queue
 * (src/app/api/cron/jobs/route.ts). It lives here, and not in the route, so that adding a pass is a
 * one-line append to `maintenanceTasks` instead of an edit to the route body that every other pass
 * has to be rebased over.
 *
 * Two rules for anyone appending an entry:
 *
 * 1. `name` is a public key of the cron response — docs/DEPLOY.md documents it and monitoring reads
 *    it. Pick a name once and never rename it; the four below are the names the route has always
 *    returned.
 * 2. `run` owns its own failures only in the sense that it may throw: runMaintenanceTasks catches,
 *    publishes the message under the pass's name, and carries on to the next pass and to the drain.
 *    It must not swallow a failure silently, and it must return something JSON-serialisable.
 *
 * Scheduled campaigns are claimed here, before the drain, so a campaign that came due in this tick
 * still goes out in this tick rather than waiting for the next cron.
 */

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type MaintenanceTask = {
  /** The key this pass's result is published under in the cron route's JSON. */
  name: string;
  run: () => Promise<JsonValue>;
};

export const maintenanceTasks: MaintenanceTask[] = [
  { name: "maintenance", run: () => runCheckoutMaintenance() },
  { name: "webhooks", run: () => runWebhookMaintenance() },
  { name: "campaignsStarted", run: () => scanDueCampaigns() },
  { name: "rateWindowsSwept", run: () => sweepRateWindows() },
  // before the sweeps, because it arms replays for events that never became orders and the retention
  // pass is what eventually deletes the rows it reads
  { name: "stripeEvents", run: () => runStripeEventMaintenance() },
  // last, and with its own wall-clock budget: deleting what the database no longer needs is the one
  // pass whose work can always wait for the next run
  { name: "retention", run: () => runRetentionSweep() },
];

export type MaintenanceResults = Record<string, JsonValue>;

/**
 * Run each pass in order until the wall clock reaches `deadlineAt`, and return one entry per pass:
 * its result, `{ error }` if it threw, or `null` if the clock ran out before it started. Every pass
 * always has a key, so the response shape does not change with how far the run got.
 *
 * The deadline is the same clock the drain is charged against, which is the point: a slow pass
 * spends the drain's budget rather than pushing the function past its maxDuration and being killed
 * with jobs still claimed.
 */
export async function runMaintenanceTasks(tasks: MaintenanceTask[], deadlineAt: number): Promise<MaintenanceResults> {
  const results: MaintenanceResults = {};
  for (const task of tasks) {
    if (Date.now() >= deadlineAt) {
      results[task.name] = null;
      continue;
    }
    try {
      results[task.name] = await task.run();
    } catch (e) {
      // one pass failing must not cost the passes after it, or the drain: the queue is the part of
      // this route that carries customer-visible work (emails, webhook deliveries, campaign batches)
      const message = e instanceof Error ? e.message : String(e);
      results[task.name] = { error: message.slice(0, 2000) };
      console.error(`[cron] maintenance pass ${task.name} failed: ${message}`);
    }
  }
  return results;
}
