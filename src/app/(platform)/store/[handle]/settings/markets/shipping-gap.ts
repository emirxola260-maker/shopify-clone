/**
 * The two pure rules behind Settings › Markets' shipping warning, beside the screen that renders it.
 *
 * They live here rather than inside the client component so they can be held to a test: the warning
 * is the whole point of reading the store's delivery zones on that page, and a filter written inline
 * in JSX is a filter nothing can fail on. What stays in the component is the rendering.
 */

/** A market's country as the card carries it: the code the zones are compared against, and a name. */
export type MarketCountry = { code: string; name: string };

/**
 * The countries of one market that no delivery zone covers.
 *
 * `shipsTo` is the store's shipping countries, or **null meaning everywhere** — which is not the
 * empty set: a store that has drawn no map, or whose zones name rest of world, ships anywhere, and
 * `shippingCountryCodesForStore` answers null for all of those. Null therefore warns about nothing,
 * which is the answer for every store with the default rest-of-world zone.
 */
export function unshippedCountries(countries: readonly MarketCountry[], shipsTo: ReadonlySet<string> | null): MarketCountry[] {
  return shipsTo ? countries.filter((c) => !shipsTo.has(c.code)) : [];
}

/** "Norway", "Iceland and Norway", "Iceland, Norway, Denmark and 2 more" — named, then counted. */
export function namesSentence(countries: readonly { name: string }[]): string {
  const names = countries.map((c) => c.name);
  if (names.length > 3) return `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
