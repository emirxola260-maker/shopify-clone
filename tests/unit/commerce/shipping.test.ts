import { describe, expect, it } from "vitest";
import {
  combineRateSets,
  destinationIsRestOfWorld,
  matchZone,
  NONE_HANDLE,
  pickupHandle,
  resolveDeliveryOptions,
  revalidateDeliveryOption,
  shippingCountryCodes,
  shipsEverywhere,
  type DeliveryConditionInput,
  type DeliveryDestination,
  type DeliveryLocationGroupInput,
  type DeliveryMethodDefinitionInput,
  type DeliveryOptionsResult,
  type DeliveryProfileInput,
  type DeliveryZoneCountryInput,
  type DeliveryZoneInput,
  type PickupLocationInput,
  type ShippableLineInput,
  type ShippingCountryRule,
} from "@/lib/commerce/shipping";
import { COUNTRIES } from "@/lib/countries";

// ---------- builders ----------

const rate = (id: string, name: string, price: number, over: Partial<DeliveryMethodDefinitionInput> = {}): DeliveryMethodDefinitionInput => ({
  id,
  name,
  description: null,
  active: true,
  price,
  position: 0,
  conditions: [],
  ...over,
});

const country = (countryCode: string, provinceCodes: string[] = []): DeliveryZoneCountryInput => ({
  countryCode,
  restOfWorld: false,
  provinceCodes,
});

const ROW: DeliveryZoneCountryInput = { countryCode: null, restOfWorld: true, provinceCodes: [] };

const zone = (
  id: string,
  countries: DeliveryZoneCountryInput[],
  methodDefinitions: DeliveryMethodDefinitionInput[] = [],
  position = 0,
): DeliveryZoneInput => ({ id, position, countries, methodDefinitions });

const group = (id: string, locationIds: string[], zones: DeliveryZoneInput[]): DeliveryLocationGroupInput => ({ id, locationIds, zones });

const profile = (id: string, isDefault: boolean, locationGroups: DeliveryLocationGroupInput[]): DeliveryProfileInput => ({
  id,
  isDefault,
  locationGroups,
});

const line = (over: Partial<ShippableLineInput> = {}): ShippableLineInput => ({
  locationId: "L1",
  deliveryProfileId: null,
  discountedTotal: 1000,
  quantity: 1,
  weightGrams: 500,
  ...over,
});

const pickup = (id: string, name: string, over: Partial<PickupLocationInput> = {}): PickupLocationInput => ({
  id,
  name,
  isActive: true,
  localPickupEnabled: true,
  canSupplyAll: true,
  pickupTime: "TWENTY_FOUR_HOURS",
  instructions: null,
  ...over,
});

const price = (field: "TOTAL_PRICE", operator: DeliveryConditionInput["operator"], criteriaAmount: number): DeliveryConditionInput => ({
  field,
  operator,
  criteriaAmount,
});
const weight = (operator: DeliveryConditionInput["operator"], criteriaWeightGrams: number): DeliveryConditionInput => ({
  field: "TOTAL_WEIGHT",
  operator,
  criteriaWeightGrams,
});

const US_CA: DeliveryDestination = { countryCode: "US", provinceCode: "CA" };

/** Compact view of the options: "handle | title | price". */
const view = (r: DeliveryOptionsResult) => r.options.map((o) => `${o.handle} | ${o.title} | ${o.price}`);

/** A general profile shipping from L1 to the whole US with the given rates. */
const general = (rates: DeliveryMethodDefinitionInput[], locationIds = ["L1"]) =>
  profile("p-general", true, [group("g-general", locationIds, [zone("z-us", [country("US")], rates)])]);

// ---------- matchZone ----------

describe("matchZone", () => {
  const zRow = zone("z-row", [ROW]);
  const zUs = zone("z-us", [country("US"), country("CA")]);
  const zWest = zone("z-west", [country("US", ["CA", "NV"])]);

  it("prefers exact country+province over the whole country over rest of world", () => {
    const zones = [zRow, zUs, zWest];
    expect(matchZone(zones, US_CA)?.id).toBe("z-west");
    expect(matchZone(zones, { countryCode: "US", provinceCode: "TX" })?.id).toBe("z-us");
    expect(matchZone(zones, { countryCode: "CA", provinceCode: "ON" })?.id).toBe("z-us");
    expect(matchZone(zones, { countryCode: "DE", provinceCode: null })?.id).toBe("z-row");
  });

  it("matches the whole-country zone when the destination has no province", () => {
    expect(matchZone([zWest, zUs, zRow], { countryCode: "US", provinceCode: null })?.id).toBe("z-us");
  });

  it("does not let rest of world pick up provinces a zone deliberately left out", () => {
    const zones = [zWest, zRow];
    expect(matchZone(zones, { countryCode: "US", provinceCode: "HI" })).toBeNull();
    expect(matchZone(zones, { countryCode: "US", provinceCode: null })).toBeNull();
    expect(matchZone(zones, { countryCode: "FR", provinceCode: null })?.id).toBe("z-row");
  });

  it("returns null when nothing matches or there are no zones", () => {
    expect(matchZone([zUs], { countryCode: "DE", provinceCode: null })).toBeNull();
    expect(matchZone([], US_CA)).toBeNull();
  });

  it("compares country and province codes case-insensitively", () => {
    expect(matchZone([zUs, zWest], { countryCode: "us", provinceCode: "ca" })?.id).toBe("z-west");
  });

  it("breaks ties between equally specific zones by position, then id", () => {
    const b = zone("z-b", [country("US")], [], 2);
    const a = zone("z-a", [country("US")], [], 2);
    const first = zone("z-first", [country("US")], [], 1);
    expect(matchZone([b, a, first], US_CA)?.id).toBe("z-first");
    expect(matchZone([b, a], US_CA)?.id).toBe("z-a");
  });
});

// ---------- destinationIsRestOfWorld ----------

describe("destinationIsRestOfWorld", () => {
  const zRow = zone("z-row", [ROW]);
  const zUs = zone("z-us", [country("US"), country("CA")]);
  const zWest = zone("z-west", [country("US", ["CA", "NV"])]);
  const withZones = (zones: DeliveryZoneInput[], isDefault = true) => [profile("p-general", isDefault, [group("g-general", ["L1"], zones)])];

  it("answers exactly what matchZone answers: the catch-all zone, not a zone that names the country", () => {
    const profiles = withZones([zRow, zUs, zWest]);
    for (const d of [{ countryCode: "JP", provinceCode: null }, { countryCode: "DE", provinceCode: "BE" }]) {
      expect(matchZone([zRow, zUs, zWest], d)?.id).toBe("z-row");
      expect(destinationIsRestOfWorld(profiles, d)).toBe(true);
    }
    for (const d of [US_CA, { countryCode: "US", provinceCode: "TX" }, { countryCode: "CA", provinceCode: null }]) {
      expect(matchZone([zRow, zUs, zWest], d)?.id).not.toBe("z-row");
      expect(destinationIsRestOfWorld(profiles, d)).toBe(false);
    }
  });

  it("is false for a province the merchant deliberately left out, which matches no zone at all", () => {
    const profiles = withZones([zWest, zRow]);
    expect(matchZone([zWest, zRow], { countryCode: "US", provinceCode: "HI" })).toBeNull();
    expect(destinationIsRestOfWorld(profiles, { countryCode: "US", provinceCode: "HI" })).toBe(false);
    expect(destinationIsRestOfWorld(profiles, { countryCode: "FR", provinceCode: null })).toBe(true);
  });

  it("is false when the store has no catch-all zone, no default profile, or no usable destination", () => {
    expect(destinationIsRestOfWorld(withZones([zUs]), { countryCode: "JP", provinceCode: null })).toBe(false);
    expect(destinationIsRestOfWorld(withZones([zRow], false), { countryCode: "JP", provinceCode: null })).toBe(false);
    expect(destinationIsRestOfWorld([], { countryCode: "JP", provinceCode: null })).toBe(false);
    expect(destinationIsRestOfWorld(withZones([zRow]), null)).toBe(false);
    expect(destinationIsRestOfWorld(withZones([zRow]), { countryCode: "  ", provinceCode: null })).toBe(false);
  });

  it("compares codes case-insensitively and ignores profiles that are not the default one", () => {
    expect(destinationIsRestOfWorld(withZones([zRow, zUs]), { countryCode: "us", provinceCode: "ca" })).toBe(false);
    expect(destinationIsRestOfWorld(withZones([zRow, zUs]), { countryCode: " jp ", provinceCode: null })).toBe(true);
    const custom = profile("p-custom", false, [group("g-custom", ["L1"], [zone("z-jp", [country("JP")])])]);
    expect(destinationIsRestOfWorld([...withZones([zRow, zUs]), custom], { countryCode: "JP", provinceCode: null })).toBe(true);
  });

  it("does not call a destination rest of world when another location group of the profile names it", () => {
    const profiles = [
      profile("p-general", true, [group("g-a", ["L1"], [zRow]), group("g-b", ["L2"], [zone("z-jp", [country("JP")])])]),
    ];
    expect(destinationIsRestOfWorld(profiles, { countryCode: "JP", provinceCode: null })).toBe(false);
    expect(destinationIsRestOfWorld(profiles, { countryCode: "DE", provinceCode: null })).toBe(true);
  });
});

// ---------- shipsEverywhere / shippingCountryCodes ----------

describe("shipsEverywhere / shippingCountryCodes", () => {
  // exactly how checkout's shippingCountries() reaches the rows: every profile, group and zone, flat
  const rowsOf = (profiles: DeliveryProfileInput[]) => profiles.flatMap((p) => p.locationGroups.flatMap((g) => g.zones.flatMap((z) => z.countries)));
  const oneProfile = (zones: DeliveryZoneInput[]) => [profile("p-general", true, [group("g-general", ["L1"], zones)])];

  it("ships everywhere when the merchant has drawn no zones at all", () => {
    expect(shipsEverywhere([])).toBe(true);
    expect(shipsEverywhere(rowsOf([]))).toBe(true);
    expect(shipsEverywhere(rowsOf(oneProfile([])))).toBe(true);
    expect(shippingCountryCodes([])).toEqual(new Set());
  });

  it("ships everywhere when any zone anywhere carries a rest-of-world row", () => {
    expect(shipsEverywhere(rowsOf(oneProfile([zone("z-row", [ROW])])))).toBe(true);
    // a named country beside the catch-all does not narrow it
    expect(shipsEverywhere(rowsOf(oneProfile([zone("z-us", [country("US")]), zone("z-row", [ROW])])))).toBe(true);
    // and a second profile's catch-all counts too, because the list is flat on purpose
    const custom = profile("p-custom", false, [group("g-custom", ["L2"], [zone("z-row", [ROW])])]);
    expect(shipsEverywhere(rowsOf([...oneProfile([zone("z-us", [country("US")])]), custom]))).toBe(true);
    // the marker itself names no country, so it never joins the union
    expect(shippingCountryCodes([ROW, country("US")])).toEqual(new Set(["US"]));
  });

  it("drops the marker by its flag, not by its code happening to be null", () => {
    // `countryCode` and `restOfWorld` are independent columns: only the two write sites in
    // src/server/modules/shipping/index.ts keep a marker's code null, and a caller asking for codes
    // without asking shipsEverywhere first should not have to inherit that discipline.
    const malformed: ShippingCountryRule = { countryCode: "US", restOfWorld: true };
    expect(shippingCountryCodes([malformed])).toEqual(new Set());
    expect(shippingCountryCodes([malformed, country("CA")])).toEqual(new Set(["CA"]));
    // checkout cannot see the difference: such a row already answers everywhere before the union is built
    expect(shipsEverywhere([malformed])).toBe(true);
  });

  it("is the union of the named countries across profiles, groups and zones, deduped", () => {
    const custom = profile("p-custom", false, [group("g-custom", ["L2"], [zone("z-jp", [country("JP"), country("US")])])]);
    const profiles = [
      profile("p-general", true, [
        group("g-a", ["L1"], [zone("z-na", [country("US"), country("CA")])]),
        group("g-b", ["L3"], [zone("z-mx", [country("MX", ["ROO"])])]),
      ]),
      custom,
    ];
    const rows = rowsOf(profiles);
    expect(shipsEverywhere(rows)).toBe(false);
    expect(shippingCountryCodes(rows)).toEqual(new Set(["US", "CA", "MX", "JP"]));
    // a country named for only some of its provinces is still a country this store ships to
    expect(shippingCountryCodes(rows).has("MX")).toBe(true);
  });

  it("leaves an unrecognised union to the caller's fallback rather than answering nowhere", () => {
    // the two empty shapes never reach the fallback: they ship everywhere outright
    expect(shipsEverywhere(rowsOf(oneProfile([zone("z-empty", [])])))).toBe(true);
    // what does reach it is a union COUNTRIES holds nothing for — the caller then offers every country,
    // because an address form with no countries on it cannot be completed at all
    const rows = rowsOf(oneProfile([zone("z-odd", [country("XX")])]));
    expect(shipsEverywhere(rows)).toBe(false);
    const codes = shippingCountryCodes(rows);
    expect(COUNTRIES.filter((c) => codes.has(c.code))).toEqual([]);
    // and a real code does resolve, so the filter is not vacuous
    expect(COUNTRIES.filter((c) => shippingCountryCodes(rowsOf(oneProfile([zone("z-us", [country("US")])]))).has(c.code)).map((c) => c.code)).toEqual(["US"]);
  });
});

// ---------- resolveDeliveryOptions ----------

describe("resolveDeliveryOptions", () => {
  it("returns a single NONE option when nothing requires shipping", () => {
    const r = resolveDeliveryOptions({
      destination: null,
      lines: [],
      profiles: [],
      pickupLocations: [pickup("P1", "Downtown")],
    });
    expect(r).toEqual({
      unshippable: false,
      needsAddress: false,
      options: [{ handle: NONE_HANDLE, type: "NONE", title: "No shipping required", description: null, price: 0 }],
    });
  });

  it("lists the matching zone's rates sorted by price, then title", () => {
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line()],
      profiles: [
        general([
          rate("r-express", "Express", 1500, { position: 0, description: "1-2 business days" }),
          rate("r-standard", "Standard", 500, { position: 1 }),
          rate("r-economy", "Economy", 500, { position: 2 }),
        ]),
      ],
    });
    expect(r.unshippable).toBe(false);
    expect(r.needsAddress).toBe(false);
    expect(view(r)).toEqual(["r-economy | Economy | 500", "r-standard | Standard | 500", "r-express | Express | 1500"]);
    expect(r.options[2]).toEqual({
      handle: "r-express",
      type: "SHIPPING",
      title: "Express",
      description: "1-2 business days",
      price: 1500,
    });
  });

  it("skips inactive rates", () => {
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line()],
      profiles: [general([rate("r-std", "Standard", 500), rate("r-old", "Old rate", 100, { active: false })])],
    });
    expect(view(r)).toEqual(["r-std | Standard | 500"]);
  });

  it("applies TOTAL_PRICE conditions inclusively on the discounted subtotal", () => {
    const profiles = [
      general([
        rate("r-free", "Free shipping", 0, { conditions: [price("TOTAL_PRICE", "GREATER_THAN_OR_EQUAL_TO", 5000)] }),
        rate("r-small", "Standard", 400, { conditions: [price("TOTAL_PRICE", "LESS_THAN_OR_EQUAL_TO", 4999)] }),
      ]),
    ];
    const at = (totals: number[]) =>
      view(resolveDeliveryOptions({ destination: US_CA, lines: totals.map((t) => line({ discountedTotal: t })), profiles }));
    expect(at([2500, 2500])).toEqual(["r-free | Free shipping | 0"]);
    expect(at([2500, 2499])).toEqual(["r-small | Standard | 400"]);
  });

  it("requires every condition of a rate to hold (price band)", () => {
    const profiles = [
      general([
        rate("r-mid", "Mid", 700, {
          conditions: [price("TOTAL_PRICE", "GREATER_THAN_OR_EQUAL_TO", 1000), price("TOTAL_PRICE", "LESS_THAN_OR_EQUAL_TO", 2000)],
        }),
        rate("r-any", "Any", 900),
      ]),
    ];
    const at = (t: number) => view(resolveDeliveryOptions({ destination: US_CA, lines: [line({ discountedTotal: t })], profiles }));
    expect(at(999)).toEqual(["r-any | Any | 900"]);
    expect(at(1000)).toEqual(["r-mid | Mid | 700", "r-any | Any | 900"]);
    expect(at(2000)).toEqual(["r-mid | Mid | 700", "r-any | Any | 900"]);
    expect(at(2001)).toEqual(["r-any | Any | 900"]);
  });

  it("applies TOTAL_WEIGHT conditions on quantity × unit weight, boundaries included", () => {
    const profiles = [
      general([
        rate("r-light", "Light", 500, { conditions: [weight("LESS_THAN_OR_EQUAL_TO", 1000)] }),
        rate("r-heavy", "Heavy", 1500, { conditions: [weight("GREATER_THAN_OR_EQUAL_TO", 1000)] }),
      ]),
    ];
    const at = (quantity: number, weightGrams: number) =>
      view(resolveDeliveryOptions({ destination: US_CA, lines: [line({ quantity, weightGrams })], profiles }));
    expect(at(2, 500)).toEqual(["r-light | Light | 500", "r-heavy | Heavy | 1500"]);
    expect(at(1, 999)).toEqual(["r-light | Light | 500"]);
    expect(at(3, 334)).toEqual(["r-heavy | Heavy | 1500"]);
  });

  it("handles large quantities and weights without losing precision", () => {
    const profiles = [
      general([
        rate("r-freight", "Freight", 250_000, { conditions: [weight("GREATER_THAN_OR_EQUAL_TO", 2_000_000_000)] }),
        rate("r-parcel", "Parcel", 900, { conditions: [weight("LESS_THAN_OR_EQUAL_TO", 30_000)] }),
      ]),
    ];
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line({ quantity: 100_000, weightGrams: 25_000, discountedTotal: 999_999_999 })],
      profiles,
    });
    expect(view(r)).toEqual(["r-freight | Freight | 250000"]);
  });

  it("hides a rate whose condition has no criteria value", () => {
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line()],
      profiles: [
        general([
          rate("r-broken", "Broken free", 0, { conditions: [{ field: "TOTAL_PRICE", operator: "GREATER_THAN_OR_EQUAL_TO", criteriaAmount: null }] }),
          rate("r-std", "Standard", 500),
        ]),
      ],
    });
    expect(view(r)).toEqual(["r-std | Standard | 500"]);
  });

  it("supports zero subtotals and zero-price rates", () => {
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line({ discountedTotal: 0, weightGrams: 0 })],
      profiles: [general([rate("r-free", "Free", 0, { conditions: [price("TOTAL_PRICE", "LESS_THAN_OR_EQUAL_TO", 0)] })])],
    });
    expect(view(r)).toEqual(["r-free | Free | 0"]);
  });

  it("is unshippable when the destination matches no zone, but keeps pickup options", () => {
    const r = resolveDeliveryOptions({
      destination: { countryCode: "DE", provinceCode: null },
      lines: [line()],
      profiles: [general([rate("r-std", "Standard", 500)])],
      pickupLocations: [pickup("P1", "Downtown")],
    });
    expect(r.unshippable).toBe(true);
    expect(view(r)).toEqual(["pickup:P1 | Downtown | 0"]);
  });

  it("is unshippable when a zone matches but no rate qualifies", () => {
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line({ discountedTotal: 100 })],
      profiles: [general([rate("r-free", "Free", 0, { conditions: [price("TOTAL_PRICE", "GREATER_THAN_OR_EQUAL_TO", 5000)] })])],
    });
    expect(r).toEqual({ unshippable: true, needsAddress: false, options: [] });
  });

  it("is unshippable when the line's location is not in any location group of its profile", () => {
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line({ locationId: "L1" }), line({ locationId: "L7" })],
      profiles: [general([rate("r-std", "Standard", 500)])],
    });
    expect(r.unshippable).toBe(true);
  });

  it("uses the default profile for lines without one (and for unknown profile ids)", () => {
    const profiles = [general([rate("r-std", "Standard", 500)])];
    const nullProfile = resolveDeliveryOptions({ destination: US_CA, lines: [line({ deliveryProfileId: null })], profiles });
    const unknown = resolveDeliveryOptions({ destination: US_CA, lines: [line({ deliveryProfileId: "p-deleted" })], profiles });
    expect(view(nullProfile)).toEqual(["r-std | Standard | 500"]);
    expect(view(unknown)).toEqual(view(nullProfile));
  });

  it("is unshippable when a line needs the default profile and none is given", () => {
    const custom = profile("p-custom", false, [group("g", ["L1"], [zone("z", [country("US")], [rate("r", "Standard", 1)])])]);
    const r = resolveDeliveryOptions({ destination: US_CA, lines: [line({ deliveryProfileId: null })], profiles: [custom] });
    expect(r.unshippable).toBe(true);
  });

  it("evaluates TOTAL_PRICE on the whole cart subtotal (all profiles), boundary included", () => {
    // review fix: this used to be per profile (general subtotal 3000 → no free tier on a 6000 cart);
    // Shopify documents price-based rates as applying to the total price of the cart
    const heavy = profile("p-heavy", false, [group("g-heavy", ["L1"], [zone("z-h", [country("US")], [rate("h-std", "Standard", 2000)])])]);
    const at = (heavyTotal: number) =>
      view(
        resolveDeliveryOptions({
          destination: US_CA,
          lines: [line({ discountedTotal: 3000 }), line({ discountedTotal: heavyTotal, deliveryProfileId: "p-heavy" })],
          profiles: [
            general([
              rate("g-free", "Standard", 0, { conditions: [price("TOTAL_PRICE", "GREATER_THAN_OR_EQUAL_TO", 5000)] }),
              rate("g-std", "Standard", 500, { conditions: [price("TOTAL_PRICE", "LESS_THAN_OR_EQUAL_TO", 4999)] }),
            ]),
            heavy,
          ],
        }),
      );
    expect(at(1999)).toEqual(["g-std+h-std | Standard | 2500"]);
    expect(at(2000)).toEqual(["g-free+h-std | Standard | 2000"]);
  });

  it("merges same-name rates across profiles by summing their prices", () => {
    const heavy = profile("p-heavy", false, [
      group("g-heavy", ["L1"], [zone("z-h", [country("US")], [rate("h-std", "Standard", 2000), rate("h-exp", "Express", 4000)])]),
    ]);
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line({ deliveryProfileId: "p-heavy" }), line()],
      profiles: [heavy, general([rate("g-std", "Standard", 500), rate("g-exp", "express", 1500)])],
    });
    // default profile first in handles/titles; name matching ignores case
    expect(view(r)).toEqual(["g-std+h-std | Standard | 2500", "g-exp+h-exp | express | 5500"]);
  });

  it("combines differently named rates as a Cartesian product with ' + ' titles", () => {
    const freight = profile("p-freight", false, [
      group("g-freight", ["L1"], [zone("z-f", [country("US")], [rate("f-frt", "Freight", 5000)])]),
    ]);
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line(), line({ deliveryProfileId: "p-freight" })],
      profiles: [general([rate("g-std", "Standard", 500), rate("g-exp", "Express", 1500)]), freight],
    });
    expect(view(r)).toEqual(["g-std+f-frt | Standard + Freight | 5500", "g-exp+f-frt | Express + Freight | 6500"]);
  });

  it("merges shared names and multiplies out the rest when sets partly overlap", () => {
    const custom = profile("p-custom", false, [
      group("g-custom", ["L1"], [zone("z-c", [country("US")], [rate("c-std", "Standard", 2000), rate("c-frt", "Freight", 5000)])]),
    ]);
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line(), line({ deliveryProfileId: "p-custom" })],
      profiles: [general([rate("g-std", "Standard", 500), rate("g-exp", "Express", 1500)]), custom],
    });
    expect(view(r)).toEqual(["g-std+c-std | Standard | 2500", "g-exp+c-frt | Express + Freight | 6500"]);
  });

  it("gives the same result whatever order lines and profiles arrive in", () => {
    const bulky = profile("p-bulky", false, [
      group("g-bulky", ["L1"], [zone("z-b", [country("US")], [rate("b-std", "Standard", 200), rate("b-exp", "Express", 400)])]),
    ]);
    const freight = profile("p-freight", false, [
      group("g-freight", ["L1"], [zone("z-f", [country("US")], [rate("f-frt", "Freight", 1000)])]),
    ]);
    const gen = general([rate("g-std", "Standard", 100), rate("g-exp", "Express", 300)]);
    const lines = [line(), line({ deliveryProfileId: "p-bulky" }), line({ deliveryProfileId: "p-freight" })];
    const a = resolveDeliveryOptions({ destination: US_CA, lines, profiles: [gen, bulky, freight] });
    const b = resolveDeliveryOptions({ destination: US_CA, lines: [...lines].reverse(), profiles: [freight, gen, bulky] });
    expect(view(a)).toEqual([
      "g-std+b-std+f-frt | Standard + Freight | 1300",
      "g-exp+b-exp+f-frt | Express + Freight | 1700",
    ]);
    expect(b).toEqual(a);
  });

  it("charges per location when a profile's lines ship from two locations", () => {
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line({ locationId: "L2" }), line({ locationId: "L1" })],
      profiles: [general([rate("r-std", "Standard", 500)], ["L1", "L2"])],
    });
    expect(view(r)).toEqual(["r-std+r-std | Standard | 1000"]);
  });

  it("uses each location's own group and zone", () => {
    const gen = profile("p-general", true, [
      group("g-east", ["L1"], [zone("z-e", [country("US")], [rate("e-std", "Standard", 500)])]),
      group("g-west", ["L2"], [zone("z-w", [country("US", ["CA"])], [rate("w-std", "Standard", 300)])]),
    ]);
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line({ locationId: "L1" }), line({ locationId: "L2" })],
      profiles: [gen],
    });
    expect(view(r)).toEqual(["e-std+w-std | Standard | 800"]);
  });

  it("keeps only the cheapest of same-name rates that qualify together in one zone", () => {
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line({ quantity: 2, weightGrams: 500 })],
      profiles: [
        general([
          rate("r-std-heavy", "Standard", 1500, { conditions: [weight("GREATER_THAN_OR_EQUAL_TO", 1000)] }),
          rate("r-std-light", "Standard", 1000, { conditions: [weight("LESS_THAN_OR_EQUAL_TO", 1000)] }),
        ]),
      ],
    });
    expect(view(r)).toEqual(["r-std-light | Standard | 1000"]);
  });

  it("joins distinct descriptions of combined rates", () => {
    const custom = profile("p-custom", false, [
      group("g-custom", ["L1"], [
        zone("z-c", [country("US")], [
          rate("c-std", "Standard", 2000, { description: "5-7 days" }),
          rate("c-exp", "Express", 3000, { description: "2 days" }),
          rate("c-eco", "Economy", 100),
        ]),
      ]),
    ]);
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line(), line({ deliveryProfileId: "p-custom" })],
      profiles: [
        general([
          rate("g-std", "Standard", 500, { description: "3-5 days" }),
          rate("g-exp", "Express", 1500, { description: "2 days" }),
          rate("g-eco", "Economy", 100),
        ]),
        custom,
      ],
    });
    expect(r.options.map((o) => [o.title, o.description])).toEqual([
      ["Economy", null],
      ["Standard", "3-5 days + 5-7 days"],
      ["Express", "2 days"],
    ]);
  });

  it("offers local pickup at active, pickup-enabled locations that can supply everything", () => {
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line()],
      profiles: [general([rate("r-free", "Free shipping", 0), rate("r-std", "Standard", 500)])],
      pickupLocations: [
        pickup("P1", "Downtown", { instructions: "Ring the bell", pickupTime: "ONE_HOUR" }),
        pickup("P2", "Closed store", { isActive: false }),
        pickup("P3", "No pickup", { localPickupEnabled: false }),
        pickup("P4", "Empty shelves", { canSupplyAll: false }),
        pickup("P5", "Airport"),
      ],
    });
    expect(view(r)).toEqual([
      "pickup:P5 | Airport | 0",
      "pickup:P1 | Downtown | 0",
      "r-free | Free shipping | 0",
      "r-std | Standard | 500",
    ]);
    expect(r.options[1]).toEqual({
      handle: pickupHandle("P1"),
      type: "PICK_UP",
      title: "Downtown",
      description: "Ring the bell",
      price: 0,
      pickupLocationId: "P1",
      pickupTime: "ONE_HOUR",
      pickupAddress: null,
    });
  });

  it("asks for an address when there is none, still offering pickup", () => {
    const r = resolveDeliveryOptions({
      destination: null,
      lines: [line()],
      profiles: [general([rate("r-std", "Standard", 500)])],
      pickupLocations: [pickup("P1", "Downtown")],
    });
    expect(r.needsAddress).toBe(true);
    expect(r.unshippable).toBe(false);
    expect(view(r)).toEqual(["pickup:P1 | Downtown | 0"]);
  });

  it("treats a blank country code as a missing address", () => {
    const r = resolveDeliveryOptions({
      destination: { countryCode: " ", provinceCode: null },
      lines: [line()],
      profiles: [general([rate("r-std", "Standard", 500)])],
    });
    expect(r).toEqual({ unshippable: false, needsAddress: true, options: [] });
  });

  it("rejects non-integer or negative money, quantities and weights", () => {
    const profiles = [general([rate("r-std", "Standard", 500)])];
    const run = (lines: ShippableLineInput[], p: DeliveryProfileInput[] = profiles) =>
      () => resolveDeliveryOptions({ destination: US_CA, lines, profiles: p });
    expect(run([line({ discountedTotal: 10.5 })])).toThrow(RangeError);
    expect(run([line({ discountedTotal: -1 })])).toThrow(RangeError);
    expect(run([line({ quantity: 1.5 })])).toThrow(RangeError);
    expect(run([line({ weightGrams: -3 })])).toThrow(RangeError);
    expect(run([line()], [general([rate("r-bad", "Bad", 4.99)])])).toThrow(RangeError);
  });
});

// ---------- combineRateSets ----------

describe("combineRateSets", () => {
  const r = (id: string, name: string, p: number) => ({ id, name, description: null, price: p });

  it("returns nothing for no sets and passes a single set through", () => {
    expect(combineRateSets([])).toEqual([]);
    expect(combineRateSets([[r("a", "A", 5)]])).toEqual([
      { handle: "a", type: "SHIPPING", title: "A", description: null, price: 5 },
    ]);
  });

  it("returns nothing when any set is empty", () => {
    expect(combineRateSets([[r("a", "A", 5)], []])).toEqual([]);
  });

  it("treats a rate name that itself contains ' + ' as one name", () => {
    const options = combineRateSets([
      [r("si", "Standard + Insurance", 700), r("s", "Standard", 500)],
      [r("i", "Insurance", 200)],
    ]);
    // different rate choices, so neither is dropped as a duplicate of the other
    expect(options.map((o) => `${o.handle} | ${o.title} | ${o.price}`)).toEqual([
      "s+i | Standard + Insurance | 700",
      "si+i | Standard + Insurance + Insurance | 900",
    ]);
  });

  it("falls back to the full Cartesian product when overlapping names form a cycle", () => {
    const options = combineRateSets([
      [r("x1", "X", 100), r("y1", "Y", 200)],
      [r("y2", "Y", 10), r("z2", "Z", 20)],
      [r("z3", "Z", 1), r("x3", "X", 2)],
    ]);
    // no choice uses each shared name consistently, so every combination is priced;
    // combinations offering the same set of names keep only the cheapest one
    expect(options.map((o) => `${o.handle} | ${o.title} | ${o.price}`)).toEqual([
      "x1+y2+z3 | X + Y + Z | 111",
      "x1+y2+x3 | X + Y | 112",
      "x1+z2+z3 | X + Z | 121",
      "y1+y2+z3 | Y + Z | 211",
    ]);
  });
});

// ---------- revalidateDeliveryOption ----------

describe("revalidateDeliveryOption", () => {
  const fresh = resolveDeliveryOptions({
    destination: US_CA,
    lines: [line()],
    profiles: [general([rate("r-std", "Standard", 650)])],
    pickupLocations: [pickup("P1", "Downtown")],
  }).options;

  it("returns the fresh option for a handle that is still offered", () => {
    expect(revalidateDeliveryOption("r-std", fresh)).toEqual({
      handle: "r-std",
      type: "SHIPPING",
      title: "Standard",
      description: null,
      price: 650,
    });
    expect(revalidateDeliveryOption("pickup:P1", fresh)?.pickupLocationId).toBe("P1");
  });

  it("returns null for a handle that is gone or missing", () => {
    expect(revalidateDeliveryOption("r-express", fresh)).toBeNull();
    expect(revalidateDeliveryOption(null, fresh)).toBeNull();
    expect(revalidateDeliveryOption(undefined, fresh)).toBeNull();
    expect(revalidateDeliveryOption("", fresh)).toBeNull();
    expect(revalidateDeliveryOption("r-std", [])).toBeNull();
  });
});

// ---------- adversarial review ----------

describe("resolveDeliveryOptions (adversarial review)", () => {
  it("evaluates TOTAL_PRICE on the whole cart subtotal, even across profiles", () => {
    // Shopify's worked example: two $30 items in two profiles, a $60 order meets "over $50" in each
    const heavy = profile("p-heavy", false, [group("g-heavy", ["L1"], [zone("z-h", [country("US")], [rate("h-std", "Standard", 2000)])])]);
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line({ discountedTotal: 3000 }), line({ discountedTotal: 3000, deliveryProfileId: "p-heavy" })],
      profiles: [
        general([
          rate("g-free", "Standard", 0, { conditions: [price("TOTAL_PRICE", "GREATER_THAN_OR_EQUAL_TO", 5000)] }),
          rate("g-std", "Standard", 500, { conditions: [price("TOTAL_PRICE", "LESS_THAN_OR_EQUAL_TO", 4999)] }),
        ]),
        heavy,
      ],
    });
    expect(view(r)).toEqual(["g-free+h-std | Standard | 2000"]);
  });

  it("evaluates TOTAL_PRICE on the cart subtotal when the cart ships from two locations", () => {
    const free = (id: string) => rate(id, "Free", 0, { conditions: [price("TOTAL_PRICE", "GREATER_THAN_OR_EQUAL_TO", 5000)] });
    const gen = profile("p-general", true, [
      group("g-east", ["L1"], [zone("z-e", [country("US")], [free("e-free"), rate("e-std", "Standard", 500)])]),
      group("g-west", ["L2"], [zone("z-w", [country("US")], [free("w-free"), rate("w-std", "Standard", 700)])]),
    ]);
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line({ locationId: "L1", discountedTotal: 3000 }), line({ locationId: "L2", discountedTotal: 2000 })],
      profiles: [gen],
    });
    expect(view(r)).toEqual(["e-free+w-free | Free | 0", "e-std+w-std | Standard | 1200"]);
  });

  it("keeps TOTAL_WEIGHT per profile/location pair (each profile's parcel is weighed on its own)", () => {
    const heavy = profile("p-heavy", false, [group("g-heavy", ["L1"], [zone("z-h", [country("US")], [rate("h-frt", "Freight", 9000)])])]);
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line({ weightGrams: 600 }), line({ weightGrams: 50_000, deliveryProfileId: "p-heavy" })],
      profiles: [
        general([
          rate("g-light", "Light", 500, { conditions: [weight("LESS_THAN_OR_EQUAL_TO", 1000)] }),
          rate("g-heavy", "Heavy", 1500, { conditions: [weight("GREATER_THAN_OR_EQUAL_TO", 1001)] }),
        ]),
        heavy,
      ],
    });
    expect(view(r)).toEqual(["g-light+h-frt | Light + Freight | 9500"]);
  });

  it("passes the pickup location's address through to the pickup option (spec: pickupTime, instructions, address)", () => {
    const address = { address1: "1 Main St", address2: null, city: "Springfield", provinceCode: "IL", zip: "62701", countryCode: "US" };
    const r = resolveDeliveryOptions({
      destination: null,
      lines: [line()],
      profiles: [],
      pickupLocations: [pickup("P1", "Downtown", { address }), pickup("P2", "Airport")],
    });
    expect(r.options.find((o) => o.handle === "pickup:P1")?.pickupAddress).toEqual(address);
    expect(r.options.find((o) => o.handle === "pickup:P2")?.pickupAddress).toBeNull();
  });

  it("rejects weight and subtotal sums that leave the safe integer range instead of comparing rounded floats", () => {
    const profiles = [general([rate("r-std", "Standard", 500, { conditions: [weight("LESS_THAN_OR_EQUAL_TO", Number.MAX_SAFE_INTEGER)] })])];
    // 3 × 3002399751580331 = 9007199254740993, which is not representable and would round down to MAX_SAFE + 1
    expect(() =>
      resolveDeliveryOptions({ destination: US_CA, lines: [line({ quantity: 3, weightGrams: 3_002_399_751_580_331 })], profiles }),
    ).toThrow(RangeError);
    expect(() =>
      resolveDeliveryOptions({
        destination: US_CA,
        lines: [line({ discountedTotal: Number.MAX_SAFE_INTEGER }), line({ discountedTotal: 1 })],
        profiles,
      }),
    ).toThrow(RangeError);
  });

  it("accepts sums that land exactly on the safe integer limit", () => {
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line({ discountedTotal: Number.MAX_SAFE_INTEGER - 1 }), line({ discountedTotal: 1, weightGrams: 0 })],
      profiles: [general([rate("r-std", "Standard", 500, { conditions: [price("TOTAL_PRICE", "GREATER_THAN_OR_EQUAL_TO", Number.MAX_SAFE_INTEGER)] })])],
    });
    expect(view(r)).toEqual(["r-std | Standard | 500"]);
    expect(combineRateSets([[{ id: "a", name: "A", description: null, price: Number.MAX_SAFE_INTEGER - 1 }], [{ id: "b", name: "A", description: null, price: 1 }]])[0].price).toBe(
      Number.MAX_SAFE_INTEGER,
    );
  });

  it("offers only the shared name when one profile has fewer rates (no half-merged combinations)", () => {
    const oversized = profile("p-big", false, [group("g-big", ["L1"], [zone("z-b", [country("US")], [rate("b-std", "Standard", 2000)])])]);
    const r = resolveDeliveryOptions({
      destination: US_CA,
      lines: [line(), line({ deliveryProfileId: "p-big" })],
      profiles: [general([rate("g-std", "Standard", 500), rate("g-exp", "Express", 1500)]), oversized],
    });
    expect(view(r)).toEqual(["g-std+b-std | Standard | 2500"]);
  });

  it("asks for an address before judging shippability", () => {
    const r = resolveDeliveryOptions({ destination: null, lines: [line({ locationId: "L-nowhere" })], profiles: [] });
    expect(r).toEqual({ options: [], unshippable: false, needsAddress: true });
  });

  it("is deterministic and does not mutate its inputs", () => {
    const profiles = [
      general([rate("r-b", "Standard", 500, { position: 2 }), rate("r-a", "Express", 900, { position: 1 })]),
    ];
    const lines = [line(), line({ quantity: 0, discountedTotal: 0 })];
    const snapshot = JSON.parse(JSON.stringify({ profiles, lines }));
    const first = resolveDeliveryOptions({ destination: US_CA, lines, profiles });
    expect(resolveDeliveryOptions({ destination: US_CA, lines, profiles })).toEqual(first);
    expect({ profiles, lines }).toEqual(snapshot);
  });
});

describe("matchZone (adversarial review)", () => {
  it("prefers an exact province zone even when a whole-country zone has a lower position", () => {
    const whole = zone("z-us", [country("US")], [], 0);
    const west = zone("z-west", [country("US", ["CA"])], [], 9);
    expect(matchZone([whole, west], US_CA)?.id).toBe("z-west");
  });

  it("uses rest of world for a country no zone names, with or without a province", () => {
    const zones = [zone("z-us", [country("US")]), zone("z-row", [ROW])];
    expect(matchZone(zones, { countryCode: "CA", provinceCode: "ON" })?.id).toBe("z-row");
    expect(matchZone(zones, { countryCode: "CA", provinceCode: null })?.id).toBe("z-row");
  });

  it("returns null for a blank country code", () => {
    expect(matchZone([zone("z-row", [ROW])], { countryCode: "  ", provinceCode: null })).toBeNull();
  });
});

describe("combineRateSets (adversarial review)", () => {
  const r = (id: string, name: string, p: number) => ({ id, name, description: null, price: p });

  it("rejects fractional, negative or unsafe prices instead of emitting them", () => {
    expect(() => combineRateSets([[r("a", "A", 4.99)]])).toThrow(RangeError);
    expect(() => combineRateSets([[r("a", "A", -1)]])).toThrow(RangeError);
    expect(() => combineRateSets([[r("a", "A", Number.MAX_SAFE_INTEGER)], [r("b", "A", 1)]])).toThrow(RangeError);
  });

  it("gives order-independent handles and titles for the same sets", () => {
    const sets = [
      [r("s1", "Standard", 100), r("e1", "Express", 300)],
      [r("s2", "Standard", 50), r("f2", "Freight", 900)],
    ];
    const once = combineRateSets(sets);
    expect(combineRateSets(sets)).toEqual(once);
    expect(once.map((o) => `${o.handle} | ${o.title} | ${o.price}`)).toEqual([
      "s1+s2 | Standard | 150",
      "e1+f2 | Express + Freight | 1200",
    ]);
  });
});

describe("revalidateDeliveryOption (adversarial review)", () => {
  it("returns the fresh price after the merchant edits the rate, so the caller can detect the change", () => {
    const at = (p: number) =>
      resolveDeliveryOptions({ destination: US_CA, lines: [line()], profiles: [general([rate("r-std", "Standard", p)])] }).options;
    const stored = at(500)[0];
    const fresh = revalidateDeliveryOption(stored.handle, at(650));
    expect(fresh?.price).toBe(650);
    expect(fresh?.price).not.toBe(stored.price);
  });

  it("drops a pickup selection once that location can no longer supply the cart", () => {
    const options = resolveDeliveryOptions({
      destination: null,
      lines: [line()],
      profiles: [],
      pickupLocations: [pickup("P1", "Downtown", { canSupplyAll: false })],
    }).options;
    expect(revalidateDeliveryOption(pickupHandle("P1"), options)).toBeNull();
  });
});
