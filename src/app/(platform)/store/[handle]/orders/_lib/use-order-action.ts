"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import type { ActionResult } from "@/lib/action";

/** Toast shown when an action fails without a user-facing message (network error, server crash). */
export const UNEXPECTED_ERROR = "Something went wrong. Try again.";

type Options<T> = {
  /** Success toast; a function gets the action's data. */
  success?: string | ((data: T) => string);
  onSuccess?: (data: T) => void;
  onError?: (res: { error: string; fieldErrors?: Record<string, string[]> }) => void;
  /** Refresh the page's server data after success (default true). */
  refresh?: boolean;
};

/**
 * Runs an orders server action the same way on every screen: the service error goes to an error
 * toast, success shows its toast and refreshes the server data. `pending` stays true while the
 * action is in flight (use it to disable buttons and show "…ing" labels).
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
        toast.error(UNEXPECTED_ERROR);
        return;
      }
      if (!res.ok) {
        opts.onError?.(res);
        toast.error(res.error);
        return;
      }
      const message = typeof opts.success === "function" ? opts.success(res.data) : opts.success;
      if (message) toast.success(message);
      opts.onSuccess?.(res.data);
      if (opts.refresh !== false) router.refresh();
    });
  return { pending, run };
}
