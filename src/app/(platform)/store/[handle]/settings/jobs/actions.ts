"use server";

import * as z from "zod";
import { AuthError, requireStore } from "@/server/session";
import { retryJob } from "@/server/jobs";
import { kickJobs } from "@/server/jobs/kick";
import { fail, guarded, UserError, type ActionResult } from "@/lib/action";

/**
 * Settings › Jobs. One action: put a failed job back in the queue.
 *
 * `settings:write`, re-checked here rather than trusted from the page — a job carries whatever its
 * payload says (an email to a customer, a webhook to somebody's server), so re-arming one is a
 * write on this store's behalf. `retryJob` scopes the update by store id as well, so even a valid
 * id from another store changes nothing.
 */

const jobIdSchema = z.string().trim().min(1).max(64);

export async function retryJobAction(handle: string, id: unknown): Promise<ActionResult<{ id: string }>> {
  const jobId = jobIdSchema.safeParse(id);
  if (!jobId.success) return fail("Job not found");
  return guarded(async () => {
    const { store } = await writer(handle);
    const job = await retryJob(store.id, jobId.data);
    // run it now rather than at the next cron: the merchant is watching this screen
    kickJobs();
    return { id: job.id };
  });
}

async function writer(handle: string) {
  try {
    return await requireStore(handle, { settings: ["write"] });
  } catch (e) {
    if (e instanceof AuthError && e.code === "UNAUTHENTICATED") throw new UserError("Your session has ended. Log in again to make this change.");
    throw e;
  }
}
