import "server-only";
import { db } from "@/server/db";
import { enqueue } from "@/server/jobs";
import { kickJobs } from "@/server/jobs/kick";
import { releaseExpiredReservations } from "@/server/modules/inventory/reservations";
import { releaseExpiredGiftCardHolds } from "@/server/modules/gift-cards";

/**
 * Checkout housekeeping: give back the stock and the gift card money held by checkouts that were
 * never paid, and queue abandoned-checkout emails once a store's delay has passed. Runs from the
 * cron route and, throttled, after checkout page loads (Vercel Hobby cron only fires daily).
 */

const THROTTLE_MS = 5 * 60_000;
let lastRun = 0;

export async function releaseExpiredCheckoutReservations(now = new Date()) {
  return db.$transaction((tx) => releaseExpiredReservations(tx, now), { timeout: 60_000 });
}

/**
 * The money twin of the reservation sweep, and the only thing that ever gives back a gift card hold
 * whose cart was simply abandoned — nobody comes back to that checkout to release it. Holds expire
 * at the same instant as the stock they were frozen beside.
 */
export async function releaseExpiredCheckoutGiftCardHolds(now = new Date()) {
  return db.$transaction((tx) => releaseExpiredGiftCardHolds(tx, now), { timeout: 60_000 });
}

export async function scheduleAbandonedCheckoutEmails(now = new Date(), opts: { storeId?: string } = {}) {
  const stores = await db.store.findMany({ where: { abandonedCheckoutEmailEnabled: true, ...(opts.storeId ? { id: opts.storeId } : {}) }, select: { id: true, abandonedCheckoutDelayMinutes: true } });
  let queued = 0;
  for (const store of stores) {
    const cutoff = new Date(now.getTime() - store.abandonedCheckoutDelayMinutes * 60_000);
    const carts = await db.cart.findMany({
      where: {
        storeId: store.id,
        status: "ACTIVE",
        recoveryEmailState: "NOT_SENT",
        email: { not: null },
        checkoutStartedAt: { not: null, lte: cutoff },
        // don't chase carts older than a week
        lastActivityAt: { lte: cutoff, gte: new Date(now.getTime() - 7 * 86_400_000) },
        lines: { some: {} },
      },
      select: { id: true },
      take: 200,
    });
    for (const cart of carts) {
      await db.$transaction(async (tx) => {
        const claimed = await tx.cart.updateMany({ where: { id: cart.id, recoveryEmailState: "NOT_SENT" }, data: { recoveryEmailState: "SCHEDULED" } });
        if (claimed.count) await enqueue(tx, "SEND_EMAIL", { kind: "ABANDONED_CHECKOUT", cartId: cart.id }, { storeId: store.id, uniqueKey: `abandoned-checkout:${cart.id}` });
      });
      queued++;
    }
  }
  return queued;
}

export async function runCheckoutMaintenance(now = new Date()) {
  const released = await releaseExpiredCheckoutReservations(now);
  const giftCardHoldsReleased = await releaseExpiredCheckoutGiftCardHolds(now);
  const emails = await scheduleAbandonedCheckoutEmails(now);
  if (emails) kickJobs();
  return { released, giftCardHoldsReleased, emails };
}

/** Fire-and-forget, at most every few minutes per server instance. */
export function maybeRunCheckoutMaintenance() {
  const now = Date.now();
  if (now - lastRun < THROTTLE_MS) return;
  lastRun = now;
  void runCheckoutMaintenance().catch((e) => console.error("[checkout] maintenance failed", e));
}
