/**
 * Shipping carriers offered wherever staff enter tracking (Fulfill items, Add/Edit tracking), the
 * public tracking pages of carriers whose link can be built from the number alone, and the one
 * tracking-URL rule both screens validate with. Pure (client + server).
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

/** Named carriers (everything but "Other"), e.g. for a free-text suggestion list. */
export const NAMED_CARRIERS: readonly Carrier[] = CARRIERS.filter((c) => c !== "Other");

const TRACKING_PAGES: Partial<Record<Carrier, (number: string) => string>> = {
  UPS: (n) => `https://www.ups.com/track?tracknum=${n}`,
  USPS: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`,
  FedEx: (n) => `https://www.fedex.com/fedextrack/?trknbr=${n}`,
  "DHL Express": (n) => `https://www.dhl.com/global-en/home/tracking/tracking-express.html?submit=1&tracking-id=${n}`,
  "Canada Post": (n) => `https://www.canadapost-postescanada.ca/track-reperage/en#/search?searchFor=${n}`,
  "Royal Mail": (n) => `https://www.royalmail.com/track-your-item#/tracking-results/${n}`,
  "Australia Post": (n) => `https://auspost.com.au/mypost/track/#/details/${n}`,
};

/** The known carrier a free-text company name refers to (case and surrounding spaces ignored). */
function carrierFor(company: string | null | undefined): Carrier | null {
  const name = company?.trim().toLowerCase();
  return (name && CARRIERS.find((c) => c.toLowerCase() === name)) || null;
}

/** True when a tracking link can be generated for this carrier. */
export function hasTrackingPage(company: string | null | undefined): boolean {
  const carrier = carrierFor(company);
  return Boolean(carrier && TRACKING_PAGES[carrier]);
}

/** Carrier's public tracking page for a number, or null for unknown carriers / blank numbers. */
export function carrierTrackingUrl(company: string | null | undefined, number: string | null | undefined): string | null {
  const n = number?.trim();
  const carrier = carrierFor(company);
  const build = carrier ? TRACKING_PAGES[carrier] : undefined;
  return n && build ? build(encodeURIComponent(n)) : null;
}

export const TRACKING_URL_ERROR = "Enter a valid URL starting with http:// or https://";

/**
 * Tracking links end up as hrefs on the order page and in shipping emails, so only web addresses
 * are accepted (the orders service applies the same http(s) rule).
 */
export function isTrackingUrl(value: string): boolean {
  if (/\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.hostname.length > 0;
  } catch {
    return false;
  }
}
