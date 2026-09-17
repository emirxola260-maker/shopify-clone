import { runJobs } from "@/server/jobs";
import { registerAllJobHandlers } from "@/server/jobs/handlers";
import { runCheckoutMaintenance } from "@/server/modules/checkout";
import { sweepRateWindows } from "@/server/api/rate-limit";
import { runWebhookMaintenance } from "@/server/modules/webhooks";
import { scanDueCampaigns } from "@/server/modules/campaigns/send";

/**
 * Drains the job queue (emails, webhook retries, scans) after checkout housekeeping (expired stock
 * holds, abandoned-checkout emails). Called by Vercel Cron with "Authorization: Bearer $CRON_SECRET";
 * also callable manually for local testing.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const maintenance = await runCheckoutMaintenance();
  const webhooks = await runWebhookMaintenance();
  // scheduled campaigns are claimed before the drain, so one that came due goes out in this pass
  const campaignsStarted = await scanDueCampaigns();
  registerAllJobHandlers();
  const result = await runJobs({ maxJobs: 200, budgetMs: 50_000 });
  return Response.json({ ...result, maintenance, webhooks, campaignsStarted, rateWindowsSwept: await sweepRateWindows() });
}
