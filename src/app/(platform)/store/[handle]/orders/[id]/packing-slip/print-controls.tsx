"use client";

import { useLayoutEffect } from "react";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";

export function PrintButton() {
  return (
    <Button type="button" onClick={() => window.print()}>
      <Printer aria-hidden /> Print
    </Button>
  );
}

/**
 * Flags the document while the packing slip is on screen so the print stylesheet hides the
 * admin chrome. The effect is torn down when the route is left or kept mounted hidden, so
 * printing any other admin page is unaffected.
 */
export function PrintMode() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-packing-slip", "");
    return () => root.removeAttribute("data-packing-slip");
  }, []);
  return null;
}
