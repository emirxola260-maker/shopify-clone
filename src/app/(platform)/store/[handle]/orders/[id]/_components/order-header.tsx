"use client";

import Link from "next/link";
import { useLayoutEffect, useState } from "react";
import { Archive, ArchiveRestore, ArrowLeft, ChevronDown, Pencil, Printer, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Badge, FinancialStatusBadge, FulfillmentStatusBadge } from "../../_lib/status-badges";
import { useOrderAction } from "../../_lib/use-order-action";
import { setOrdersArchivedAction } from "../../actions";
import { CancelOrderDialog } from "./cancel-order-dialog";
import type { OrderHeaderView } from "./types";

/** Page header: order name, status badges, date/channel, Refund/Restock and the More actions menu. */
export function OrderHeader({ handle, header, canWrite, canRefund }: { handle: string; header: OrderHeaderView; canWrite: boolean; canRefund: boolean }) {
  const { pending, run } = useOrderAction();
  const [cancelOpen, setCancelOpen] = useState(false);
  const base = `/store/${handle}/orders/${header.id}`;

  // a hidden (kept-mounted) route must not come back with its modal still open
  useLayoutEffect(() => () => setCancelOpen(false), []);

  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-2">
        <Link href={`/store/${handle}/orders`} className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-md hover:bg-[var(--p-surface-hover)]" aria-label="Back to orders">
          <ArrowLeft className="size-4" aria-hidden />
        </Link>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight">{header.name}</h1>
            <FinancialStatusBadge status={header.financialStatus} />
            <FulfillmentStatusBadge status={header.fulfillmentStatus} />
            {header.cancelled && <Badge tone="critical">Cancelled</Badge>}
            {header.archived && <Badge>Archived</Badge>}
          </div>
          <p className="mt-0.5 text-[13px] text-[var(--p-text-subdued)]">
            {header.createdLabel} from {header.channel}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2">
        {header.canReturn && canWrite && (
          <Button asChild variant="outline">
            <Link href={`${base}/returns/new`}>Return items</Link>
          </Button>
        )}
        {header.refundLabel && canRefund && (
          <Button asChild variant="outline">
            <Link href={`${base}/refund`}>{header.refundLabel}</Link>
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" disabled={pending}>
              More actions <ChevronDown aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuItem asChild>
              <Link href={`${base}/packing-slip`} target="_blank" rel="noopener">
                <Printer aria-hidden /> Print packing slip
              </Link>
            </DropdownMenuItem>
            {canWrite && header.canEdit && (
              <DropdownMenuItem asChild>
                <Link href={`${base}/edit`}>
                  <Pencil aria-hidden /> Edit items
                </Link>
              </DropdownMenuItem>
            )}
            {canWrite && (
              <DropdownMenuItem
                onClick={() => run(() => setOrdersArchivedAction(handle, [header.id], !header.archived), { success: header.archived ? "Order unarchived" : "Order archived" })}
              >
                {header.archived ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}
                {header.archived ? "Unarchive" : "Archive"}
              </DropdownMenuItem>
            )}
            {canWrite && !header.cancelled && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  disabled={header.hasFulfilledItems || Boolean(header.openReturnName)}
                  onClick={() => setCancelOpen(true)}
                  className="items-start"
                >
                  <XCircle aria-hidden className="mt-0.5" />
                  <span className="grid">
                    <span>Cancel order</span>
                    {header.hasFulfilledItems ? (
                      <span className="text-xs text-[var(--p-text-subdued)]">Orders with fulfilled items can’t be cancelled</span>
                    ) : (
                      header.openReturnName && <span className="text-xs text-[var(--p-text-subdued)]">Close or decline return {header.openReturnName} first</span>
                    )}
                  </span>
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {cancelOpen && <CancelOrderDialog handle={handle} header={header} canRefund={canRefund} onClose={() => setCancelOpen(false)} />}
    </div>
  );
}
