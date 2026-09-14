"use client";

import Link from "next/link";
import { useState } from "react";
import { ChevronRight, Gift, Percent, Receipt, Truck, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { KIND_LABELS, type DiscountKind } from "@/lib/schemas/discount";
import { CLASS_LABELS } from "./summary";

const OPTIONS: { kind: DiscountKind; icon: LucideIcon; help: string }[] = [
  { kind: "AMOUNT_OFF_PRODUCTS", icon: Percent, help: "Take a percentage or fixed amount off specific products or collections" },
  { kind: "BUY_X_GET_Y", icon: Gift, help: "Reward customers who buy certain items with other items at a lower price" },
  { kind: "AMOUNT_OFF_ORDER", icon: Receipt, help: "Take a percentage or fixed amount off the whole order" },
  { kind: "FREE_SHIPPING", icon: Truck, help: "Waive shipping costs on qualifying orders" },
];

/** "Create discount" button that first asks which of the four discount types to create. */
export function CreateDiscountButton({ handle }: { handle: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" onClick={() => setOpen(true)}>
        Create discount
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="gap-3 sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Select discount type</DialogTitle>
            <DialogDescription>Choose what the discount takes off. You can set conditions and dates next.</DialogDescription>
          </DialogHeader>
          <ul className="-mx-1 divide-y divide-[var(--p-border)] overflow-hidden rounded-lg border border-[var(--p-border)]">
            {OPTIONS.map(({ kind, icon: Icon, help }) => (
              <li key={kind}>
                <Link
                  href={`/store/${handle}/discounts/new?kind=${kind}`}
                  onClick={() => setOpen(false)}
                  className="flex items-center gap-3 px-3 py-3 text-left text-[13px] hover:bg-[var(--p-surface-hover)] focus-visible:bg-[var(--p-surface-hover)] focus-visible:outline-none"
                >
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-[var(--p-surface-secondary)]">
                    <Icon className="size-4 text-[var(--p-text-subdued)]" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{KIND_LABELS[kind]}</span>
                    <span className="block text-xs text-[var(--p-text-subdued)]">{help}</span>
                  </span>
                  <span className="hidden text-xs text-[var(--p-text-subdued)] sm:block">{CLASS_LABELS[kind]}</span>
                  <ChevronRight className="size-4 text-[var(--p-text-subdued)]" />
                </Link>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
