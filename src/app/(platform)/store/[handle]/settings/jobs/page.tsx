import type { JobStatus } from "@/generated/prisma/client";
import { requireStoreOrRedirect, storeAllows } from "@/server/session";
import { listStoreJobs, STORE_JOBS_PAGE_SIZE, type JobType } from "@/server/jobs";
import { dateTimeLabel } from "@/lib/dates";
import { suspended } from "@/components/suspended";
import { JOB_TYPE_LABELS, jobAge, type JobRowView } from "./job-labels";
import { JobsTable } from "./jobs-table";

export const metadata = { title: "Jobs" };

const STATUSES: JobStatus[] = ["PENDING", "RUNNING", "FAILED", "SUCCEEDED", "CANCELLED"];

const isStatus = (value: string | undefined): value is JobStatus => STATUSES.includes(value as JobStatus);
const isType = (value: string | undefined): value is JobType => value !== undefined && value in JOB_TYPE_LABELS;

/**
 * Settings › Jobs: the background work this store has waiting, running, or given up on.
 *
 * Everything the admin does asynchronously goes through the Job table — order confirmations,
 * webhook deliveries, campaign batches, CSV exports — and until this page existed the only record
 * of a job that exhausted its attempts was a `console.error` on a server the merchant cannot read
 * (src/server/jobs/index.ts). "The confirmation email never arrived" had no answer anywhere in the
 * product.
 *
 * Reads go through `listStoreJobs`, not Prisma, for the same reason the activity log goes through
 * `listActivity`: the store scoping is the security boundary and belongs in one place. That
 * function also decides — deliberately, and it says so — that a job with no store id is
 * platform-level work and is never shown here.
 */
export default suspended(async function JobsSettingsPage({ params, searchParams }: PageProps<"/store/[handle]/settings/jobs">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);

  const status = str("status")?.toUpperCase();
  const type = str("type")?.toUpperCase();
  const filters = { status: isStatus(status) ? status : undefined, type: isType(type) ? type : undefined };

  // `storeAllows`, not a catch-all `.then(() => true, () => false)`: a database blip or a broken
  // session must not read as "this member may not retry", which is what swallowing every rejection
  // would mean. It rethrows anything that is not an AuthError, exactly like every other screen's
  // access probe. The Retry action re-checks the permission itself, either way.
  const [{ rows, counts }, canWrite] = await Promise.all([listStoreJobs(store.id, filters), storeAllows(handle, { settings: ["write"] })]);

  // request-time: the session check above already made this render dynamic. One clock for every row.
  const now = new Date();
  const zone = store.ianaTimezone;
  const view: JobRowView[] = rows.map((job) => ({
    id: job.id,
    type: job.type,
    status: job.status,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    age: jobAge(job.createdAt, now),
    createdAtLong: dateTimeLabel(job.createdAt, zone),
    // A job still in the queue is waiting for its next run; one that is over has a time of death.
    // Both are timestamps in the same column, so each carries its own verb — without one, a job that
    // gave up an hour ago read as a job scheduled to run an hour ago.
    when:
      job.status === "FAILED" || job.status === "SUCCEEDED"
        ? job.finishedAt
          ? `${job.status === "FAILED" ? "Gave up" : "Finished"} ${dateTimeLabel(job.finishedAt, zone)}`
          : null
        : `Runs ${dateTimeLabel(job.runAt, zone)}`,
    lastError: job.lastError,
  }));

  return <JobsTable handle={handle} rows={view} counts={counts} filters={filters} canWrite={canWrite} truncated={rows.length >= STORE_JOBS_PAGE_SIZE} />;
});
