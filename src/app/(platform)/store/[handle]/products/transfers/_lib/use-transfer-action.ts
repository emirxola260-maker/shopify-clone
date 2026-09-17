"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import type { ActionResult } from "@/lib/action";

/** Toast shown when an action fails without a user-facing message (network error, server crash). */
const UNEXPECTED_ERROR = "Something went wrong. Try again.";

type Options<T> = {
  success?: string | ((data: T) => string);
  onSuccess?: (data: T) => void;
  /** Refresh the page's server data after success (default true). */
  refresh?: boolean;
};

/**
 * Runs a transfer server action the same way on every screen: failures go to an error toast,
 * success shows its toast and refreshes the server data. The same shape the gift card screens use.
 */
export function useTransferAction() {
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
