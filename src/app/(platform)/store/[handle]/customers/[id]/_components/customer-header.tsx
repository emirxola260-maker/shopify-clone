"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowLeft, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useCustomerAction } from "../../_lib/use-customer-action";
import { deleteCustomerAction } from "../actions";

/** Page title with the back link and "More actions" (Delete customer). */
export function CustomerHeader({ handle, customerId, name, subtitle, canWrite, orderCount }: { handle: string; customerId: string; name: string; subtitle: string; canWrite: boolean; orderCount: number }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const { pending, run } = useCustomerAction();

  const remove = () =>
    run(() => deleteCustomerAction(handle, customerId), {
      success: (res) => `${res.name} was deleted`,
      refresh: false,
      onSuccess: () => {
        setConfirm(false);
        router.replace(`/store/${handle}/customers`);
        router.refresh();
      },
      onError: () => {
        setConfirm(false);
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
            <DropdownMenuItem variant="destructive" onClick={() => setConfirm(true)}>
              Delete customer
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {confirm && (
        <AlertDialog open onOpenChange={(o) => !o && !pending && setConfirm(false)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete {name}?</AlertDialogTitle>
              <AlertDialogDescription>
                {orderCount > 0
                  ? `This customer has ${orderCount} order${orderCount === 1 ? "" : "s"}. Customers with orders can't be deleted, so their order history stays complete.`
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
    </div>
  );
}
