"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowLeft, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useCustomerAction } from "../../_lib/use-customer-action";
import { deleteCustomerAction, redactCustomerAction } from "../actions";

/** Page title with the back link and "More actions" (Delete customer, Redact personal data). */
export function CustomerHeader({
  handle,
  customerId,
  name,
  subtitle,
  canWrite,
  orderCount,
  redacted,
}: {
  handle: string;
  customerId: string;
  name: string;
  subtitle: string;
  canWrite: boolean;
  orderCount: number;
  /** their personal data has already been taken out; there is nothing left to redact */
  redacted: boolean;
}) {
  const router = useRouter();
  const [confirm, setConfirm] = useState<"delete" | "redact" | null>(null);
  const { pending, run } = useCustomerAction();

  const remove = () =>
    run(() => deleteCustomerAction(handle, customerId), {
      success: (res) => `${res.name} was deleted`,
      refresh: false,
      onSuccess: () => {
        setConfirm(null);
        router.replace(`/store/${handle}/customers`);
        router.refresh();
      },
      onError: () => {
        setConfirm(null);
      },
    });

  const redact = () =>
    run(() => redactCustomerAction(handle, customerId), {
      success: (res) => `${res.name}'s personal data was redacted`,
      onSuccess: () => setConfirm(null),
      onError: () => {
        setConfirm(null);
      },
    });

  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2">
        <Link href={`/store/${handle}/customers`} className="grid size-7 place-items-center rounded-md hover:bg-[var(--p-surface-hover)]" aria-label="Back to customers">
          <ArrowLeft className="size-4" />
        </Link>
        <div className="min-w-0">
          <h1 className="truncate text-xl font-semibold tracking-tight">{name}</h1>
          {subtitle && <p className="text-sm text-[var(--p-text-subdued)]">{subtitle}</p>}
        </div>
      </div>
      {canWrite && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline">
              More actions <ChevronDown aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem variant="destructive" onClick={() => setConfirm("delete")}>
              Delete customer
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" disabled={redacted} onClick={() => setConfirm("redact")}>
              {redacted ? "Personal data redacted" : "Redact personal data"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {confirm === "delete" && (
        <AlertDialog open onOpenChange={(o) => !o && !pending && setConfirm(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete {name}?</AlertDialogTitle>
              <AlertDialogDescription>
                {orderCount > 0
                  ? `This customer has ${orderCount} order${orderCount === 1 ? "" : "s"}. Customers with orders can't be deleted, so their order history stays complete. Use “Redact personal data” instead.`
                  : "The customer, their addresses and their timeline are deleted. This can't be undone."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={pending}
                onClick={(e) => {
                  e.preventDefault();
                  remove();
                }}
              >
                {pending ? "Deleting…" : "Delete customer"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {/*
        The confirmation says both halves out loud, because a deletion request is answered once and
        a merchant has to be able to tell the person what happened to what.
      */}
      {confirm === "redact" && (
        <AlertDialog open onOpenChange={(o) => !o && !pending && setConfirm(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Redact {name}&rsquo;s personal data?</AlertDialogTitle>
              <AlertDialogDescription asChild>
                <div className="space-y-2">
                  <p>
                    <strong className="font-medium text-[var(--p-text)]">Removed:</strong> their name, email, phone, note, saved addresses, custom fields and customer timeline; the checkouts
                    they abandoned; the address kept in your past campaign sends; and their name and email on every review they left.
                  </p>
                  <p>
                    <strong className="font-medium text-[var(--p-text)]">Kept:</strong> their {orderCount === 1 ? "order" : "orders"}, including the name, address and email address each order
                    was placed with and that order&rsquo;s own timeline, because those are your records of the sale; and the rating and text of their reviews.
                  </p>
                  {/*
                    Said plainly rather than promised away: marketing and checkout-recovery mail have no
                    address left to reach, but every order mailer writes to the order's own email, which
                    stays with the order.
                  */}
                  <p>
                    Afterwards no marketing email and no abandoned-checkout reminder can reach them, and their marketing status reads “Redacted”. Email about an order they already placed —
                    shipping, refunds, cancellations — still goes to the address that order was placed with. This can&rsquo;t be undone.
                  </p>
                </div>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={pending}
                onClick={(e) => {
                  e.preventDefault();
                  redact();
                }}
              >
                {pending ? "Redacting…" : "Redact personal data"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}
