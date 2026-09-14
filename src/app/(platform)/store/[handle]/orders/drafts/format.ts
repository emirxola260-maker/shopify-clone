import type { DraftAddressForm } from "@/server/modules/draft-orders/types";
import { countryName } from "../_lib/format";

/** Address lines of a draft's shipping address as the editor shows them (client-safe). */
export function addressLines(a: DraftAddressForm | null): string[] {
  if (!a) return [];
  return [
    [a.firstName, a.lastName].filter(Boolean).join(" "),
    a.company,
    [a.address1, a.address2].filter(Boolean).join(", "),
    [a.city, a.provinceCode, a.zip].filter(Boolean).join(" "),
    countryName(a.countryCode),
    a.phone,
  ].filter((x) => x && x.trim());
}
