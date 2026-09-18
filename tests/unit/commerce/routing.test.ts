import { describe, expect, it } from "vitest";
import {
  canSupplyAll,
  indexStock,
  rankLocations,
  routeLines,
  type RoutableLine,
  type RoutedGroup,
  type RoutingLocation,
  type StockMap,
} from "@/lib/commerce/routing";

type TestLine = RoutableLine & { id: string };

const loc = (id: string, over: Partial<RoutingLocation> = {}): RoutingLocation => ({
  id,
  isActive: true,
  fulfillsOnlineOrders: true,
  fulfillmentPriority: 0,
  isDefault: false,
  ...over,
});

const line = (id: string, inventoryItemId: string | null, quantity: number, over: Partial<TestLine> = {}): TestLine => ({
  id,
  inventoryItemId,
  quantity,
  tracked: true,
  inventoryPolicy: "DENY",
  requiresShipping: true,
  ...over,
});

/** Compact view: "LOC/TYPE: line ids" with "!" marking insufficientStock. */
const view = (groups: RoutedGroup<TestLine>[]) =>
  groups.map((g) => `${g.locationId}/${g.deliveryType}: ${g.lines.map((l) => l.id + (l.insufficientStock ? "!" : "")).join(",")}`);

/** Every routed part as [location, line id, quantity], groups in order. */
const parts = (groups: RoutedGroup<TestLine>[]) => groups.flatMap((g) => g.lines.map((l) => [g.locationId, l.id, l.quantity] as const));

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

describe("routeLines", () => {
  it("returns no groups for an empty cart", () => {
    expect(routeLines<TestLine>({ lines: [], locations: [loc("L1")], stock: {} })).toEqual([]);
    expect(routeLines<TestLine>({ lines: [], locations: [], stock: {} })).toEqual([]);
  });

  it("puts every line in one location when a single location covers the cart", () => {
    const groups = routeLines({
      lines: [line("a", "A", 3), line("b", "B", 2)],
      locations: [loc("L1", { isDefault: true }), loc("L2", { fulfillmentPriority: 1 })],
      stock: { A: { L1: 5, L2: 5 }, B: { L1: 2 } },
    });
    expect(view(groups)).toEqual(["L1/SHIPPING: a,b"]);
    expect(groups[0].insufficientStock).toBe(false);
  });

  it("picks the covering location with the lowest fulfillmentPriority", () => {
    const groups = routeLines({
      lines: [line("a", "A", 1), line("b", "B", 1)],
      locations: [loc("L1", { fulfillmentPriority: 2 }), loc("L2", { fulfillmentPriority: 1 }), loc("L3", { fulfillmentPriority: 0 })],
      stock: { A: { L1: 5, L2: 5, L3: 5 }, B: { L1: 1, L2: 1 } },
    });
    expect(view(groups)).toEqual(["L2/SHIPPING: a,b"]);
  });

  it("breaks priority ties by default location first, then by id", () => {
    const stock = { A: { "L-a": 1, "L-b": 1, "L-c": 1 } };
    const withDefault = routeLines({
      lines: [line("a", "A", 1)],
      locations: [loc("L-b"), loc("L-a"), loc("L-c", { isDefault: true })],
      stock,
    });
    expect(view(withDefault)).toEqual(["L-c/SHIPPING: a"]);
    const noDefault = routeLines({ lines: [line("a", "A", 1)], locations: [loc("L-b"), loc("L-c"), loc("L-a")], stock });
    expect(view(noDefault)).toEqual(["L-a/SHIPPING: a"]);
  });

  it("ignores inactive locations and locations that do not fulfil online orders", () => {
    const groups = routeLines({
      lines: [line("a", "A", 1)],
      locations: [
        loc("L1", { isActive: false }),
        loc("L2", { fulfillsOnlineOrders: false, isDefault: true }),
        loc("L3", { fulfillmentPriority: 5 }),
      ],
      stock: { A: { L1: 10, L2: 10, L3: 10 } },
    });
    expect(view(groups)).toEqual(["L3/SHIPPING: a"]);
  });

  it("checks the summed quantity when several lines share an inventory item", () => {
    const groups = routeLines({
      lines: [line("a1", "A", 2), line("a2", "A", 2)],
      locations: [loc("L1"), loc("L2", { fulfillmentPriority: 1 })],
      stock: { A: { L1: 3, L2: 5 } },
    });
    expect(view(groups)).toEqual(["L2/SHIPPING: a1,a2"]);
  });

  it("treats available == quantity as enough and one short as not enough", () => {
    const locations = [loc("L1"), loc("L2", { fulfillmentPriority: 1 })];
    const stock = { A: { L1: 4, L2: 10 } };
    expect(view(routeLines({ lines: [line("a", "A", 4)], locations, stock }))).toEqual(["L1/SHIPPING: a"]);
    expect(view(routeLines({ lines: [line("a", "A", 5)], locations, stock }))).toEqual(["L2/SHIPPING: a"]);
  });

  it("splits per line into the first location with enough stock when no single location covers everything", () => {
    const groups = routeLines({
      lines: [line("b", "B", 1), line("a", "A", 1)],
      locations: [loc("L2", { fulfillmentPriority: 1 }), loc("L1", { fulfillmentPriority: 0 })],
      stock: { A: { L1: 5 }, B: { L2: 5 } },
    });
    // groups follow location rank; lines keep input order inside a group
    expect(view(groups)).toEqual(["L1/SHIPPING: a", "L2/SHIPPING: b"]);
    expect(groups.every((g) => !g.insufficientStock)).toBe(true);
  });

  it("consumes stock as it splits so two lines of one item do not double-count it", () => {
    const groups = routeLines({
      lines: [line("a1", "A", 2), line("a2", "A", 2), line("b", "B", 1)],
      locations: [loc("L1"), loc("L2", { fulfillmentPriority: 1 })],
      stock: { A: { L1: 3, L2: 3 }, B: { L2: 5 } },
    });
    expect(view(groups)).toEqual(["L1/SHIPPING: a1", "L2/SHIPPING: a2,b"]);
  });

  it("routes a line nobody can cover to the highest-priority location and flags it", () => {
    // 3 units wanted and 2 in the whole store: no split covers it either, so the line is flagged
    const groups = routeLines({
      lines: [line("a", "A", 3, { inventoryPolicy: "CONTINUE" }), line("b", "B", 1)],
      locations: [loc("L1"), loc("L2", { fulfillmentPriority: 1 })],
      stock: { A: { L1: 1, L2: 1 }, B: { L2: 5 } },
    });
    expect(view(groups)).toEqual(["L1/SHIPPING: a!", "L2/SHIPPING: b"]);
    expect(groups.map((g) => g.insufficientStock)).toEqual([true, false]);
    // the policy is carried through untouched; the caller decides whether a flagged line is allowed
    expect(groups[0].lines[0].inventoryPolicy).toBe("CONTINUE");
  });

  it("counts a flagged line's shortfall against the location so later lines look elsewhere", () => {
    const groups = routeLines({
      lines: [line("a1", "A", 5), line("a2", "A", 2)],
      locations: [loc("L1"), loc("L2", { fulfillmentPriority: 1 })],
      stock: { A: { L1: 3, L2: 2 } },
    });
    expect(view(groups)).toEqual(["L1/SHIPPING: a1!", "L2/SHIPPING: a2"]);
  });

  it("treats missing and negative stock as unavailable", () => {
    const groups = routeLines({
      lines: [line("a", "A", 1)],
      locations: [loc("L1"), loc("L2", { fulfillmentPriority: 1 })],
      stock: { A: { L1: -2 } },
    });
    expect(view(groups)).toEqual(["L1/SHIPPING: a!"]);
  });

  it("lets untracked and item-less lines ship from anywhere, joining an existing shipment when splitting", () => {
    const groups = routeLines({
      lines: [
        line("u", "U", 3, { tracked: false }),
        line("a", "A", 1),
        line("custom", null, 1),
        line("b", "B", 1),
      ],
      locations: [loc("L1"), loc("L2", { fulfillmentPriority: 1 }), loc("L3", { fulfillmentPriority: 2 })],
      stock: { A: { L1: 0, L2: 5 }, B: { L3: 5 } },
    });
    expect(view(groups)).toEqual(["L2/SHIPPING: u,a,custom", "L3/SHIPPING: b"]);
  });

  it("sends an all-untracked cart to the highest-priority location", () => {
    const groups = routeLines({
      lines: [line("u", "U", 3, { tracked: false })],
      locations: [loc("L2", { fulfillmentPriority: 1 }), loc("L1")],
      stock: {},
    });
    expect(view(groups)).toEqual(["L1/SHIPPING: u"]);
  });

  it("does not flag zero-quantity lines", () => {
    const groups = routeLines({
      lines: [line("z", "A", 0)],
      locations: [loc("L1")],
      stock: {},
    });
    expect(view(groups)).toEqual(["L1/SHIPPING: z"]);
  });

  it("puts non-shippable lines in a NONE group at the default location, after the shipping groups", () => {
    const locations = [loc("L1", { isDefault: true }), loc("L2", { fulfillmentPriority: 1 })];
    const lines = [
      line("digital", "D", 1, { requiresShipping: false, tracked: false }),
      line("a", "A", 1),
      line("gift", null, 1, { requiresShipping: false }),
    ];
    expect(view(routeLines({ lines, locations, stock: { A: { L2: 5 } } }))).toEqual([
      "L2/SHIPPING: a",
      "L1/NONE: digital,gift",
    ]);
    // same location, different delivery type: still two groups
    expect(view(routeLines({ lines, locations, stock: { A: { L1: 5 } } }))).toEqual([
      "L1/SHIPPING: a",
      "L1/NONE: digital,gift",
    ]);
  });

  it("returns just the NONE group when nothing requires shipping", () => {
    const groups = routeLines({
      lines: [line("digital", "D", 1, { requiresShipping: false })],
      locations: [loc("L1"), loc("L9", { isDefault: true, fulfillmentPriority: 9 })],
      stock: {},
    });
    // "D" is tracked (builder default) and the default location L9 has none: the NONE line is flagged
    // (review fix: NONE lines used to be reported as never short, hiding an oversell at the default location)
    expect(view(groups)).toEqual(["L9/NONE: digital!"]);
    expect(groups[0].insufficientStock).toBe(true);
    const untracked = routeLines({
      lines: [line("digital", "D", 1, { requiresShipping: false, tracked: false })],
      locations: [loc("L1"), loc("L9", { isDefault: true, fulfillmentPriority: 9 })],
      stock: {},
    });
    expect(view(untracked)).toEqual(["L9/NONE: digital"]);
    expect(untracked[0].insufficientStock).toBe(false);
  });

  it("routes pickup orders to the pickup location and flags lines it cannot supply", () => {
    const groups = routeLines({
      lines: [line("a1", "A", 1), line("b", "B", 2), line("a2", "A", 1), line("d", "D", 1, { requiresShipping: false })],
      locations: [loc("L1", { isDefault: true }), loc("L2", { fulfillmentPriority: 1 })],
      stock: { A: { L1: 5, L2: 1 }, B: { L1: 5 } },
      pickupLocationId: "L2",
    });
    // d is tracked with no stock at the default location L1, so its NONE line is flagged too (review fix)
    expect(view(groups)).toEqual(["L2/PICK_UP: a1,b!,a2!", "L1/NONE: d!"]);
    expect(groups[0].insufficientStock).toBe(true);
  });

  it("falls back to the default location when no location fulfils online orders", () => {
    const locations = [loc("L1", { isDefault: true, fulfillsOnlineOrders: false }), loc("L2", { isActive: false })];
    expect(view(routeLines({ lines: [line("a", "A", 1)], locations, stock: { A: { L1: 5 } } }))).toEqual([
      "L1/SHIPPING: a",
    ]);
    expect(view(routeLines({ lines: [line("a", "A", 1)], locations, stock: {} }))).toEqual(["L1/SHIPPING: a!"]);
  });

  it("throws when there are lines but no locations", () => {
    expect(() => routeLines({ lines: [line("a", "A", 1)], locations: [], stock: {} })).toThrow(/location/);
  });

  it("rejects negative or fractional quantities", () => {
    const locations = [loc("L1")];
    expect(() => routeLines({ lines: [line("a", "A", -1)], locations, stock: {} })).toThrow(RangeError);
    expect(() => routeLines({ lines: [line("a", "A", 1.5)], locations, stock: {} })).toThrow(RangeError);
  });

  it("handles large quantities", () => {
    const groups = routeLines({
      lines: [line("a", "A", 1_000_000)],
      locations: [loc("L1"), loc("L2", { fulfillmentPriority: 1 })],
      stock: { A: { L1: 999_999, L2: 1_000_000 } },
    });
    expect(view(groups)).toEqual(["L2/SHIPPING: a"]);
  });

  it("keeps caller fields on routed lines and does not mutate the input", () => {
    const input = { ...line("a", "A", 1), title: "Mug", discountedTotal: 1250 };
    const groups = routeLines({ lines: [input], locations: [loc("L1")], stock: { A: { L1: 1 } } });
    expect(groups[0].lines[0]).toEqual({ ...input, insufficientStock: false });
    expect(input).not.toHaveProperty("insufficientStock");
  });

  it("is independent of the order locations are passed in", () => {
    const locations = [
      loc("L3", { fulfillmentPriority: 2 }),
      loc("L1", { isDefault: true }),
      loc("L2", { fulfillmentPriority: 1 }),
    ];
    const lines = [line("a", "A", 1), line("b", "B", 1), line("c", "C", 1)];
    const stock = { A: { L2: 1 }, B: { L3: 1 }, C: { L2: 1, L1: 1 } };
    const forward = view(routeLines({ lines, locations, stock }));
    const reversed = view(routeLines({ lines, locations: [...locations].reverse(), stock }));
    expect(forward).toEqual(["L1/SHIPPING: c", "L2/SHIPPING: a", "L3/SHIPPING: b"]);
    expect(reversed).toEqual(forward);
  });
});

// ---------- one line, several locations ----------

describe("routeLines (splitting one line across locations)", () => {
  const two = [loc("L1"), loc("L2", { fulfillmentPriority: 1 })];

  it("splits a line no single location can cover over the locations that hold it, in rank order", () => {
    const groups = routeLines({
      lines: [line("a", "A", 5)],
      locations: two,
      stock: { A: { L1: 3, L2: 3 } },
    });
    expect(parts(groups)).toEqual([
      ["L1", "a", 3],
      ["L2", "a", 2],
    ]);
    expect(groups.flatMap((g) => g.lines).every((l) => !l.insufficientStock)).toBe(true);
    expect(groups.every((g) => !g.insufficientStock)).toBe(true);
    // the parts are the line, not copies of it: their quantities add back up
    expect(sum(groups.flatMap((g) => g.lines.map((l) => l.quantity)))).toBe(5);
  });

  it("leaves a cart one location covers in exactly one group", () => {
    const groups = routeLines({
      lines: [line("a", "A", 5), line("b", "B", 2)],
      locations: two,
      stock: { A: { L1: 6, L2: 3 }, B: { L1: 2 } },
    });
    expect(groups).toHaveLength(1);
    expect(parts(groups)).toEqual([
      ["L1", "a", 5],
      ["L1", "b", 2],
    ]);
  });

  it("splits only the line that needs it, leaving the others whole where they fit", () => {
    // a1 fits nowhere whole (7 > 5) and is split; a2 still fits in what a1 left at L2, so it keeps
    // one shipment instead of being spread over the rest
    const groups = routeLines({
      lines: [line("a1", "A", 7), line("a2", "A", 3)],
      locations: [loc("L1"), loc("L2", { fulfillmentPriority: 1 }), loc("L3", { fulfillmentPriority: 2 })],
      stock: { A: { L1: 5, L2: 5, L3: 5 } },
    });
    expect(parts(groups)).toEqual([
      ["L1", "a1", 5],
      ["L2", "a1", 2],
      ["L2", "a2", 3],
    ]);
  });

  it("keeps the caller's other fields on every part", () => {
    const input = { ...line("a", "A", 4), title: "Mug", unitPrice: 1250 };
    const groups = routeLines({ lines: [input], locations: two, stock: { A: { L1: 1, L2: 3 } } });
    expect(groups.flatMap((g) => g.lines)).toEqual([
      { ...input, quantity: 1, insufficientStock: false },
      { ...input, quantity: 3, insufficientStock: false },
    ]);
    expect(input.quantity).toBe(4);
  });

  it("still flags one whole line when even the locations together are short", () => {
    // 5 wanted, 4 in the store: no split covers it, so nothing is split and the flag stays put
    const groups = routeLines({ lines: [line("a", "A", 5)], locations: two, stock: { A: { L1: 3, L2: 1 } } });
    expect(view(groups)).toEqual(["L1/SHIPPING: a!"]);
    expect(parts(groups)).toEqual([["L1", "a", 5]]);
  });

  it("splits a pickup order's lines nowhere: a pickup is one handover at one location", () => {
    const groups = routeLines({ lines: [line("a", "A", 5)], locations: two, stock: { A: { L1: 3, L2: 3 } }, pickupLocationId: "L2" });
    expect(view(groups)).toEqual(["L2/PICK_UP: a!"]);
  });

  it("does not split when the caller opts out (order editing keeps one shipment per added line)", () => {
    const groups = routeLines({ lines: [line("a", "A", 5)], locations: two, stock: { A: { L1: 3, L2: 3 } }, splitLines: false });
    expect(view(groups)).toEqual(["L1/SHIPPING: a!"]);
    expect(parts(groups)).toEqual([["L1", "a", 5]]);
  });

  it("splits several lines of one item and never counts a unit twice", () => {
    const groups = routeLines({
      lines: [line("a1", "A", 4), line("a2", "A", 4)],
      locations: [loc("L1"), loc("L2", { fulfillmentPriority: 1 }), loc("L3", { fulfillmentPriority: 2 })],
      stock: { A: { L1: 3, L2: 3, L3: 2 } },
    });
    expect(parts(groups)).toEqual([
      ["L1", "a1", 3],
      ["L2", "a1", 1],
      ["L2", "a2", 2],
      ["L3", "a2", 2],
    ]);
    expect(groups.flatMap((g) => g.lines).every((l) => !l.insufficientStock)).toBe(true);
  });

  it("is deterministic and leaves the stock map alone when it splits", () => {
    const stock = { A: { L1: 3, L2: 3 } };
    const snapshot = JSON.parse(JSON.stringify(stock));
    const input = { lines: [line("a", "A", 5), line("u", "U", 1, { tracked: false })], locations: two, stock };
    const first = routeLines(input);
    expect(routeLines(input)).toEqual(first);
    expect(stock).toEqual(snapshot);
  });

  it("splits a CONTINUE line the locations cover together instead of overselling the top one", () => {
    // Before splitting, a CONTINUE line of 5 over 3 + 3 went to L1 whole and flagged, driving L1's
    // available to −2 and opening the order with an inventory hold. Covered together, it is now two
    // ordinary parts: no flag, no negative stock, nothing for the merchant to resolve. The caller's
    // policy only decides what a shortfall means, and there is no shortfall here.
    const groups = routeLines({
      lines: [line("a", "A", 5, { inventoryPolicy: "CONTINUE" })],
      locations: two,
      stock: { A: { L1: 3, L2: 3 } },
    });
    expect(parts(groups)).toEqual([
      ["L1", "a", 3],
      ["L2", "a", 2],
    ]);
    expect(groups.flatMap((g) => g.lines).some((l) => l.insufficientStock)).toBe(false);
    expect(groups.some((g) => g.insufficientStock)).toBe(false);
  });

  it("still oversells a CONTINUE line the locations cannot cover even together, whole and flagged", () => {
    const groups = routeLines({
      lines: [line("a", "A", 5, { inventoryPolicy: "CONTINUE" })],
      locations: two,
      stock: { A: { L1: 3, L2: 1 } },
    });
    expect(view(groups)).toEqual(["L1/SHIPPING: a!"]);
    expect(parts(groups)).toEqual([["L1", "a", 5]]);
  });
});

describe("rankLocations", () => {
  it("orders by fulfillmentPriority, then default first, then id", () => {
    const ranked = rankLocations([
      loc("b", { fulfillmentPriority: 1 }),
      loc("c", { fulfillmentPriority: 1, isDefault: true }),
      loc("a", { fulfillmentPriority: 1 }),
      loc("z", { fulfillmentPriority: 0 }),
    ]);
    expect(ranked.map((l) => l.id)).toEqual(["z", "c", "a", "b"]);
  });
});

describe("canSupplyAll", () => {
  const lines = [
    line("a1", "A", 2),
    line("a2", "A", 1),
    line("u", "U", 50, { tracked: false }),
    line("d", "D", 9, { requiresShipping: false }),
  ];

  it("is true when the location has enough of every shippable tracked item (summed per item)", () => {
    expect(canSupplyAll(lines, "L1", { A: { L1: 3 } })).toBe(true);
  });

  it("is false when any item is short, including one unit short", () => {
    expect(canSupplyAll(lines, "L1", { A: { L1: 2 } })).toBe(false);
    expect(canSupplyAll(lines, "L-unknown", { A: { L1: 3 } })).toBe(false);
  });

  it("is true for an untracked-only or empty cart anywhere", () => {
    expect(canSupplyAll([line("u", "U", 5, { tracked: false })], "L-anything", {})).toBe(true);
    expect(canSupplyAll([], "L1", {})).toBe(true);
  });
});

describe("indexStock", () => {
  it("builds an item → location → available map and sums repeated pairs", () => {
    const stock: StockMap = indexStock([
      { inventoryItemId: "A", locationId: "L1", available: 3 },
      { inventoryItemId: "A", locationId: "L2", available: 0 },
      { inventoryItemId: "B", locationId: "L1", available: -1 },
      // e.g. this cart's own reservation passed as an extra row
      { inventoryItemId: "A", locationId: "L1", available: 2 },
    ]);
    expect(stock).toEqual({ A: { L1: 5, L2: 0 }, B: { L1: -1 } });
  });

  it("returns an empty map for no rows", () => {
    expect(indexStock([])).toEqual({});
  });

  it("treats odd ids as plain keys without touching Object.prototype", () => {
    const stock = indexStock([{ inventoryItemId: "__proto__", locationId: "L1", available: 2 }]);
    expect(canSupplyAll([line("a", "__proto__", 2)], "L1", stock)).toBe(true);
    expect(canSupplyAll([line("a", "constructor", 1)], "L1", stock)).toBe(false);
    expect(({} as Record<string, unknown>).L1).toBeUndefined();
  });
});

// ---------- adversarial review ----------

describe("routeLines (adversarial review)", () => {
  it("finds a shortfall-free split when first-fit in line order would flag a line", () => {
    // first-fit puts a1 (2) in L1 and leaves 1 unit there, so a2 (3) fits nowhere and would be
    // flagged, overselling a DENY item at L1 while L2 still holds stock. Swapping them fits both.
    const groups = routeLines({
      lines: [line("a1", "A", 2), line("a2", "A", 3)],
      locations: [loc("L1"), loc("L2", { fulfillmentPriority: 1 })],
      stock: { A: { L1: 3, L2: 2 } },
    });
    expect(view(groups)).toEqual(["L1/SHIPPING: a2", "L2/SHIPPING: a1"]);
    expect(groups.every((g) => !g.insufficientStock)).toBe(true);
  });

  it("keeps the first-fit placement whenever first-fit already avoids shortfalls", () => {
    const groups = routeLines({
      lines: [line("a1", "A", 1), line("a2", "A", 1), line("b", "B", 1)],
      locations: [loc("L1"), loc("L2", { fulfillmentPriority: 1 })],
      stock: { A: { L1: 1, L2: 5 }, B: { L1: 1 } },
    });
    expect(view(groups)).toEqual(["L1/SHIPPING: a1,b", "L2/SHIPPING: a2"]);
  });

  it("still flags (first-fit) when no shortfall-free split exists", () => {
    const groups = routeLines({
      lines: [line("a1", "A", 2), line("a2", "A", 3), line("a3", "A", 1)],
      locations: [loc("L1"), loc("L2", { fulfillmentPriority: 1 })],
      stock: { A: { L1: 3, L2: 2 } },
    });
    // 6 units wanted, 5 available: one line must be short
    expect(groups.flatMap((g) => g.lines).filter((l) => l.insufficientStock)).toHaveLength(1);
  });

  it("gives up the exhaustive search on pathological carts and falls back to first-fit", { timeout: 2000 }, () => {
    // 31 lines of 2 units, 6 locations of 11: the totals fit (62 <= 66) but each location only
    // takes 5 lines, so no full assignment exists; the search must stop instead of exploding.
    const lines = Array.from({ length: 31 }, (_, i) => line(`a${i}`, "A", 2));
    const locations = Array.from({ length: 6 }, (_, i) => loc(`L${i}`, { fulfillmentPriority: i }));
    const stock = { A: Object.fromEntries(locations.map((l) => [l.id, 11])) };
    const routed = routeLines({ lines, locations, stock }).flatMap((g) => g.lines);
    // 30 lines fit whole, 5 units are left one per location: the last line takes two of them and is
    // the only one that ships in two parts. Nothing is short — the store holds all 62 units.
    expect(routed.filter((l) => l.insufficientStock)).toEqual([]);
    expect(routed.filter((l) => l.id === "a30").map((l) => l.quantity)).toEqual([1, 1]);
    expect(routed).toHaveLength(32);
    expect(sum(routed.map((l) => l.quantity))).toBe(62);
  });

  it("flags a tracked non-shippable line when the default location lacks stock for it", () => {
    const groups = routeLines({
      lines: [line("ticket", "T", 2, { requiresShipping: false })],
      locations: [loc("L1", { isDefault: true }), loc("L2", { fulfillmentPriority: 1 })],
      stock: { T: { L1: 1, L2: 50 } },
    });
    // spec: NONE FO at the default location; the flag must tell the caller it is short there
    expect(view(groups)).toEqual(["L1/NONE: ticket!"]);
    expect(groups[0].insufficientStock).toBe(true);
  });

  it("claims the default location's units for non-shippable lines before routing shippable ones", () => {
    // the NONE line has no choice of location, the shippable one does: it must route around it
    const groups = routeLines({
      lines: [line("s", "A", 2), line("d", "A", 2, { requiresShipping: false })],
      locations: [loc("L1", { isDefault: true }), loc("L2", { fulfillmentPriority: 1 })],
      stock: { A: { L1: 2, L2: 5 } },
    });
    expect(view(groups)).toEqual(["L2/SHIPPING: s", "L1/NONE: d"]);
  });

  it("lets untracked lines join the top candidate when every tracked line is short", () => {
    const groups = routeLines({
      lines: [line("a", "A", 5), line("u", "U", 1, { tracked: false })],
      locations: [loc("L2", { fulfillmentPriority: 1 }), loc("L1")],
      stock: { A: { L1: 1, L2: 1 } },
    });
    expect(view(groups)).toEqual(["L1/SHIPPING: a!,u"]);
  });

  it("reassigns very large same-item lines without a shortfall", () => {
    const groups = routeLines({
      lines: [line("a1", "A", 1_000_000), line("a2", "A", 2_000_000)],
      locations: [loc("L1"), loc("L2", { fulfillmentPriority: 1 })],
      stock: { A: { L1: 2_000_000, L2: 1_000_000 } },
    });
    expect(view(groups)).toEqual(["L1/SHIPPING: a2", "L2/SHIPPING: a1"]);
  });

  it("shares one stock count between a pickup group and the NONE group at the same (default) location", () => {
    const groups = routeLines({
      lines: [line("p", "A", 1), line("d", "A", 1, { requiresShipping: false })],
      locations: [loc("L1", { isDefault: true })],
      stock: { A: { L1: 1 } },
      pickupLocationId: "L1",
    });
    // one unit for two lines: the pinned NONE line claims it first, the pickup line is the one flagged
    expect(view(groups)).toEqual(["L1/PICK_UP: p!", "L1/NONE: d"]);
  });

  it("is deterministic and never mutates the stock map", () => {
    const stock = { A: { L1: 3, L2: 2 }, B: { L2: 1 } };
    const snapshot = JSON.parse(JSON.stringify(stock));
    const input = {
      lines: [line("a1", "A", 2), line("a2", "A", 3), line("b", "B", 1), line("d", "A", 1, { requiresShipping: false })],
      locations: [loc("L1", { isDefault: true }), loc("L2", { fulfillmentPriority: 1 })],
      stock,
    };
    const first = routeLines(input);
    expect(routeLines(input)).toEqual(first);
    expect(stock).toEqual(snapshot);
  });
});
