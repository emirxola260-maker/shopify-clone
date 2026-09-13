"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import type { ActionResult } from "@/lib/action";

type Options<T> = {
  success?: string;
  onSuccess?: (data: T) => void;
  onError?: (res: { error: string; fieldErrors?: Record<string, string[]> }) => void;
};

/**
 * Runs an order server action: shows the service error in a toast, or the success toast and
 * refreshes the page's server data. `pending` stays true while the action is in flight.
 */
export function useOrderAction() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = <T,>(fn: () => Promise<ActionResult<T>>, opts: Options<T> = {}) =>
    start(async () => {
      let res: ActionResult<T>;
      try {
        res = await fn();
      } catch {
        toast.error("Something went wrong. Try again.");
        return;
      }
      if (!res.ok) {
        opts.onError?.(res);
        toast.error(res.error);
        return;
      }
      if (opts.success) toast.success(opts.success);
      opts.onSuccess?.(res.data);
      router.refresh();
    });
  return { pending, run };
}
