/**
 * User-agent helpers for storefront analytics. Pure. The raw user agent is only used to drop bots
 * and to classify the device; nothing here identifies a person.
 */

export type DeviceType = "desktop" | "mobile" | "tablet" | "other";

export const DEVICE_LABELS: Record<DeviceType, string> = { desktop: "Desktop", mobile: "Mobile", tablet: "Tablet", other: "Other" };

/**
 * Crawlers, link previews, uptime monitors, headless browsers and HTTP libraries. A missing or
 * implausibly short user agent is treated as a bot too.
 */
const BOT =
  /bot\b|bot[/;_-]|crawl|spider|slurp|mediapartners|adsbot|facebookexternalhit|facebookcatalog|embedly|quora link preview|pinterest|whatsapp|skypeuripreview|vkshare|preview|scanner|monitor|uptime|pingdom|statuscake|lighthouse|pagespeed|gtmetrix|headlesschrome|phantomjs|puppeteer|python-requests|python-urllib|aiohttp|scrapy|curl\/|wget\/|httpclient|okhttp|go-http-client|java\/|libwww|axios\/|node-fetch|undici|postmanruntime|insomnia/i;

export function isBotUserAgent(userAgent: string | null | undefined): boolean {
  const ua = (userAgent ?? "").trim();
  return ua.length < 10 || BOT.test(ua);
}

export function deviceTypeFromUserAgent(userAgent: string | null | undefined): DeviceType {
  const ua = userAgent ?? "";
  if (/iPad|Tablet|PlayBook|Silk\/|Kindle|Nexus (7|9|10)\b/i.test(ua)) return "tablet";
  if (/Mobi|iPhone|iPod|Windows Phone|IEMobile|BlackBerry|BB10|Opera Mini|webOS/i.test(ua)) return "mobile";
  // Android phones say "Mobile"; Android without it is a tablet
  if (/Android/i.test(ua)) return "tablet";
  if (/Windows NT|Macintosh|Mac OS X|X11|Linux|CrOS/i.test(ua)) return "desktop";
  return "other";
}

export function deviceLabel(value: string | null | undefined): string {
  return value && value in DEVICE_LABELS ? DEVICE_LABELS[value as DeviceType] : "Other";
}
