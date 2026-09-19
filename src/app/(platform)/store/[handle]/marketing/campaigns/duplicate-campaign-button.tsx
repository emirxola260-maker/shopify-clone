"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { duplicateCampaignAction } from "./actions";

/**
 * Copy a campaign into a new draft and open it.
 *
 * One component for both places it is offered — the list's rows and the report's action row —
 * because the interesting half is the same in both: the copy is a *new* campaign, so the merchant
 * belongs in its editor rather than back on the screen they pressed it from. `router.push` on the
 * returned id is what puts them there, and nothing is refreshed on the way: the page they are
 * leaving is about to be replaced anyway.
 *
 * It carries its own transition rather than borrowing the caller's — a copy being written is no
 * reason for the campaign it came from to look busy — but still takes `disabled`, so a screen that
 * is mid-cancel can close this door with the rest.
 *
 * The button is offered only to `marketing:write`; the action re-checks that, because hiding a
 * button is presentation and a Server Action is a POST endpoint.
 */
export function DuplicateCampaignButton({
  handle,
  campaignId,
  campaignTitle,
  disabled = false,
  variant = "outline",
  size = "default",
}: {
  handle: string;
  campaignId: string;
  /** Names the campaign in the accessible name, so a table of these buttons is not a table of "Duplicate". */
  campaignTitle: string;
  disabled?: boolean;
  variant?: "outline" | "ghost";
  size?: "default" | "sm";
}) {
  const router = useRouter();
  const [busy, start] = useTransition();

  const duplicate = () =>
    start(async () => {
      const res = await duplicateCampaignAction(handle, campaignId);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Copied into a new draft");
      router.push(`/store/${handle}/marketing/campaigns/${res.data.id}`);
    });

  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      disabled={disabled || busy}
      onClick={duplicate}
      aria-label={`Duplicate ${campaignTitle}`}
      data-duplicate-campaign={campaignId}
    >
      Duplicate
    </Button>
  );
}
