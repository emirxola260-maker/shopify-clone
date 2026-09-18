"use client";

import Link from "next/link";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { allowEmailAgainAction } from "./actions";

/**
 * The addresses this store has stopped emailing, and the one way back for the ones no customer row
 * holds.
 *
 * A suppression is keyed on an address, not on a person: a hard bounce from `ops@…`, the address a
 * store's own staff alerts go to, has no customer page to appear on, so without this table it is
 * invisible in the admin and can only be lifted with SQL. The rows a customer *does* own are linked
 * here and also shown on that customer's Marketing card.
 */
export type SuppressedAddressView = { email: string; reasonLabel: string; sinceLabel: string; customerId: string | null };

export function SuppressionList({ handle, rows, canWrite }: { handle: string; rows: SuppressedAddressView[]; canWrite: boolean }) {
  if (!rows.length) {
    return <p className="px-4 pb-4 text-[13px] text-[var(--p-text-subdued)]">No addresses are blocked. A hard bounce or a spam complaint adds one, and your email keeps its reputation.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]" aria-label="Addresses this store has stopped emailing">
        <thead className="text-left text-xs text-[var(--p-text-subdued)]">
          <tr>
            <th className="px-4 py-2 font-medium">Address</th>
            <th className="px-4 py-2 font-medium">Why</th>
            <th className="px-4 py-2 font-medium">Stopped</th>
            <th className="px-4 py-2 font-medium">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <SuppressionRow key={row.email} handle={handle} row={row} canWrite={canWrite} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SuppressionRow({ handle, row, canWrite }: { handle: string; row: SuppressedAddressView; canWrite: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();

  const allowAgain = () =>
    start(async () => {
      const res = await allowEmailAgainAction(handle, row.email);
      if (!res.ok) return void toast.error(res.error);
      toast.success(res.data.removed ? `Email to ${row.email} was allowed again` : "That address was not on the list");
      router.refresh();
    });

  return (
    <tr className="border-t border-[var(--p-border)] align-top">
      <td className="px-4 py-2 break-all">
        {row.customerId ? (
          <Link href={`/store/${handle}/customers/${row.customerId}`} className="text-[var(--p-link)] hover:underline">
            {row.email}
          </Link>
        ) : (
          row.email
        )}
      </td>
      <td className="px-4 py-2">{row.reasonLabel}</td>
      <td className="px-4 py-2 whitespace-nowrap text-[var(--p-text-subdued)]">{row.sinceLabel}</td>
      <td className="px-4 py-2 text-right">
        {canWrite && (
          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={allowAgain}>
            {pending ? "Allowing…" : "Allow email again"}
          </Button>
        )}
      </td>
    </tr>
  );
}
