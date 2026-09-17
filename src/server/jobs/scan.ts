import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { enqueue, type EnqueueOptions, type JobType } from "./index";
import { db } from "@/server/db";

/**
 * Scan → claim → enqueue → batch: how a recurring scan hands work to the queue without
 * destroying the retry budget of the job it arms.
 *
 * `enqueue()`'s uniqueKey upsert sets `status: "PENDING", attempts: 0, runAt, lastError: null`
 * unconditionally (index.ts). That is right when the key names a *new* unit of work — the same
 * cart abandoned twice, a fresh export — and wrong when a scan re-arms the same key every drain:
 * the counter it resets is the one `runJobs()` uses for both the exponential backoff and the
 * `maxAttempts` ceiling, so a job that fails forever is retried forever, never reaches FAILED and
 * never surfaces its error. A job re-armed while it runs also stays PENDING and runs again
 * (runJobs' `updateMany` guard), so the scan can even race the run it just scheduled.
 *
 * The rule, therefore: **a scan claims its unit of work before it enqueues.** Claiming is a
 * status-guarded `updateMany` in the same transaction as the enqueue — it moves the row out of the
 * state the scan looks for, so the next scan does not see it and `enqueue()` is reached exactly
 * once per claim. `scheduleAbandonedCheckoutEmails` (src/server/modules/checkout/maintenance.ts)
 * is the working precedent this helper generalises.
 *
 * A job that re-enqueues *itself* to continue a long piece of work (a campaign that sends one batch
 * per run) is the same rule seen from the other side: the batch it just finished is the claim, so it
 * must have been written down — a cursor advanced, rows moved off PENDING — before the next job is
 * armed, or a crash replays it.
 */

type Tx = Prisma.TransactionClient;

export type ClaimAndEnqueueInput = {
  /**
   * Take ownership of the work, inside `tx`. A status-guarded `updateMany` whose `where` names the
   * state the scan searched for, so two runners racing on one row leave one of them with count 0.
   */
  claim: (tx: Tx) => Promise<{ count: number }>;
  type: JobType;
  payload: Record<string, unknown>;
  options?: EnqueueOptions;
};

/**
 * Claim one unit of work and, only if this caller won it, enqueue its job in the same transaction.
 * Returns whether the job was armed, so a scan can count what it queued and kick afterwards.
 *
 * Pass `tx` when the claim belongs inside a transaction the caller already opened; otherwise this
 * opens its own, which is what makes the claim and the enqueue atomic.
 */
export async function claimAndEnqueue(input: ClaimAndEnqueueInput, tx?: Tx): Promise<boolean> {
  const run = async (client: Tx) => {
    const claimed = await input.claim(client);
    if (!claimed.count) return false;
    await enqueue(client, input.type, input.payload, input.options);
    return true;
  };
  return tx ? run(tx) : db.$transaction(run);
}
