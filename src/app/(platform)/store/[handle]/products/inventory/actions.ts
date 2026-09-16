"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { setInventoryAvailable } from "@/server/modules/inventory";
import { kickJobs } from "@/server/jobs/kick";
import { guarded, type ActionResult } from "@/lib/action";

const input = z.object({ inventoryItemId: z.string().min(1), locationId: z.string().min(1), available: z.number().int().min(-1_000_000).max(1_000_000_000) });

export async function setAvailableAction(handle: string, raw: unknown): Promise<ActionResult<void>> {
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    const { inventoryItemId, locationId, available } = input.parse(raw);
    await setInventoryAvailable(store.id, { inventoryItemId, locationId, available, reason: "CORRECTION", userId: session.user.id });
    // anything the change queued (stock webhooks, later) goes out now rather than at the next cron
    kickJobs();
  });
}
