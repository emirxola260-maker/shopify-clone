/**
 * Shipping carriers offered on the Fulfill items page, plus public tracking pages for the
 * carriers whose tracking link can be built from the number alone. Pure (client + server).
 */
export const CARRIERS = [
  "UPS",
  "USPS",
  "FedEx",
  "DHL Express",
  "DHL eCommerce",
  "Canada Post",
  "Royal Mail",
  "Australia Post",
  "DPD",
  "GLS",
  "PostNL",
  "Other",
] as const;

export type Carrier = (typeof CARRIERS)[number];

const TRACKING_PAGES: Partial<Record<Carrier, (number: string) => string>> = {
  UPS: (n) => `https://www.ups.com/track?tracknum=${n}`,
  USPS: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`,
  FedEx: (n) => `https://www.fedex.com/fedextrack/?trknbr=${n}`,
  "DHL Express": (n) => `https://www.dhl.com/global-en/home/tracking/tracking-express.html?submit=1&tracking-id=${n}`,
};

export function isCarrier(value: string): value is Carrier {
  return (CARRIERS as readonly string[]).includes(value);
}

/** True when a tracking link can be generated for this carrier. */
export function hasTrackingPage(company: string | null | undefined): boolean {
  return Boolean(company && isCarrier(company) && TRACKING_PAGES[company]);
}

/** Carrier's public tracking page for a number, or null for unknown carriers / blank numbers. */
export function carrierTrackingUrl(company: string | null | undefined, number: string | null | undefined): string | null {
  const n = number?.trim();
  if (!n || !company || !isCarrier(company)) return null;
  const build = TRACKING_PAGES[company];
  return build ? build(encodeURIComponent(n)) : null;
}
