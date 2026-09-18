import { timingSafeEqual } from "node:crypto";
import { db } from "@/server/db";
import { queueHealth } from "@/server/jobs";

/**
 * Is this deployment alive?
 *
 * The point of this route is what it does *not* do. Before it existed, the only post-deploy probe
 * was a GET of /api/cron/jobs, and that route releases expired reservations, retries webhook
 * deliveries, starts due campaigns, sweeps rate windows and drains the queue. A monitor pinging it
 * every minute would have been running the store's housekeeping on a schedule nobody chose, and a
 * probe that does work cannot tell you whether the app is healthy — it can only tell you whether
 * the work succeeded. So this handler runs one `SELECT 1` and nothing else: no job is claimed, no
 * job is enqueued, no maintenance pass runs. tests/integration/jobs.test.ts asserts exactly that,
 * by counting rows either side of a call.
 *
 * Two audiences, one URL:
 *
 * - **Anyone** gets `{ ok: true }`, or 503 with `{ ok: false }` when the database cannot be reached.
 *   It is unauthenticated because a load balancer, an uptime monitor and a deploy script all need
 *   it, and it says nothing about any store — queue depth is a business signal (how many orders are
 *   being confirmed, how much mail is going out) and a stranger has no business reading it.
 * - **A caller holding CRON_SECRET** additionally gets the queue's counters. The same secret the
 *   cron route uses, compared with `timingSafeEqual` so the answer's timing does not leak it.
 *
 * A wrong token is not an error here: it falls back to the public answer rather than a 401, so a
 * monitor whose secret was rotated keeps reporting "up" instead of paging someone at 3am about an
 * app that is perfectly fine.
 *
 * No `connection()` and no route config. Under Cache Components a `GET` handler "runs at request
 * time by default" and is only prerendered when it touches neither runtime nor uncached data
 * (node_modules/next/dist/docs/01-app/01-getting-started/15-route-handlers.md, "With Cache
 * Components") — this one reads the request's headers and queries the database uncached, so there
 * is nothing to opt out of. It is also what every other route under src/app/api does. The practical
 * difference is that `connection()` throws outside a request scope, which would put this handler
 * beyond the reach of the integration test that proves it runs no jobs.
 */

/** Never cached, at any layer: a health answer from an hour ago is worse than no answer. */
const NO_STORE = { "cache-control": "no-store, max-age=0" };

function bearer(request: Request): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "");
  return match ? match[1] : null;
}

/** Whether this caller may see the counters. Length first: timingSafeEqual throws on a mismatch. */
function trusted(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const given = bearer(request);
  if (!secret || !given) return false;
  const expected = Buffer.from(secret);
  const actual = Buffer.from(given);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export async function GET(request: Request) {
  const detailed = trusted(request);
  try {
    // both paths make the round trip this probe exists to make: the counters are one query, and the
    // public path asks the cheapest question the database can answer
    if (!detailed) {
      await db.$queryRaw`SELECT 1`;
      return Response.json({ ok: true }, { headers: NO_STORE });
    }
    return Response.json({ ok: true, ...(await queueHealth()) }, { headers: NO_STORE });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[health] database unreachable: ${message}`);
    // 503, because "the app is running but cannot serve anything" is exactly what that code means
    return Response.json(detailed ? { ok: false, db: "down", error: message.slice(0, 500) } : { ok: false }, { status: 503, headers: NO_STORE });
  }
}
