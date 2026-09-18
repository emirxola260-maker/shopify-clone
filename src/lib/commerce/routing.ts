/**
 * Location routing — docs/PLAN.md Appendix D ("Location routing").
 *
 * Decides which location ships each cart line. Pure: plain data in, plain data out;
 * no database, clock, randomness or I/O.
 *
 * Rules (spec first, then the choices made where the spec is silent):
 * - Candidates are active locations that fulfil online orders, ranked by `fulfillmentPriority`
 *   (lower first), then the default location, then id (so the result never depends on input order).
 * - If ONE candidate can supply every shippable line, everything ships from it.
 * - Otherwise each stock-needing line goes to the first candidate that still has enough stock.
 *   Stock is consumed as lines are placed, so two lines of the same item never count the same units twice.
 *   CHOICE (review fix): lines of the same item are placed together. If first-fit in line order would leave
 *   one short while some other assignment covers them all (a1=2, a2=3 vs L1=3, L2=2), a bounded search finds
 *   that assignment, trying candidates in rank order, so the answer equals first-fit whenever first-fit works.
 * - A line no single candidate can supply is SPLIT when the candidates together still hold every unit this
 *   item's lines need: the line comes back once per location it draws from, each part carrying the units
 *   taken there, and the parts of one line always add up to its quantity. A part that fits one candidate
 *   whole takes it there (that is first-fit's answer, so a line never gains a shipment it does not need);
 *   the rest is taken in rank order — not largest-remaining-first, which would be no more coherent and
 *   would make the answer depend on stock the buyer cannot see. Callers that cannot represent one line in
 *   two shipments pass `splitLines: false` and get the old whole-line answer (see order editing).
 * - A line the candidates cannot cover even together goes to the highest-priority candidate with
 *   `insufficientStock: true`, whole and unsplit: half a line reserved at one location and the rest
 *   flagged would oversell that location for an order the caller is about to refuse anyway.
 *   Its shortfall is consumed there too (available may go negative, as it would under CONTINUE).
 *   Whether that is allowed is the caller's call (CONTINUE policy, Stripe path → out-of-stock hold).
 * - Lines that need no stock (untracked, no inventory item, or quantity 0) can ship from anywhere.
 *   CHOICE: when the cart has to split, they join the highest-priority location that already ships
 *   something, so they never create an extra shipment of their own.
 * - Pickup orders (`pickupLocationId`) send every shippable line to the pickup location (PICK_UP);
 *   lines it cannot supply are flagged the same way and are never split — a pickup is one handover
 *   at one counter, so there is nowhere for a second part to go.
 * - Non-shippable lines form a separate NONE group at the default location, listed last.
 *   CHOICE (review fix): their tracked units are claimed at the default location FIRST (they have no other
 *   place to go, and Appendix C commits every tracked line at its FO's location), and they are flagged when
 *   the default location is short. Shippable lines then route around what is left.
 * - CHOICE: if no location is an active online-fulfilling one (a broken store setup), the default
 *   location is used as the only candidate so checkout still gets a deterministic answer.
 *
 * Stock is `available` per inventory item per location. On the Stripe conversion path the caller
 * should add this cart's own reservations back in (see `indexStock`, which sums repeated rows).
 */

/** What happens when a variant is out of stock (ProductVariant.inventoryPolicy). */
export type InventoryPolicy = "DENY" | "CONTINUE";

/** How a group of lines reaches the customer (subset of Shopify's DeliveryMethodType). */
export type DeliveryMethodType = "SHIPPING" | "PICK_UP" | "NONE";

/** A cart/order line as routing sees it; callers may add any extra fields, which are passed through. */
export interface RoutableLine {
  /** null for custom lines without inventory (treated like untracked). */
  inventoryItemId: string | null;
  quantity: number;
  tracked: boolean;
  /** Not used to pick a location; carried so the caller can decide what a shortfall means. */
  inventoryPolicy: InventoryPolicy;
  requiresShipping: boolean;
}

/** The Location fields routing needs. */
export interface RoutingLocation {
  id: string;
  isActive: boolean;
  fulfillsOnlineOrders: boolean;
  /** Lower is routed first. */
  fulfillmentPriority: number;
  isDefault: boolean;
}

/** `available` by inventoryItemId, then locationId. Missing entries count as 0. */
export type StockMap = Readonly<Record<string, Readonly<Record<string, number>>>>;

/** One InventoryLevel-like row. */
export interface StockLevel {
  inventoryItemId: string;
  locationId: string;
  available: number;
}

/**
 * A routed line: the caller's line plus the shortfall flag. A line split over locations comes back once
 * per location, each copy carrying the units taken there in `quantity`; the copies of one line always add
 * up to the input quantity, so a caller that sums `quantity` per line id gets the line back whole.
 */
export type RoutedLine<L extends RoutableLine> = L & { insufficientStock: boolean };

/** One future fulfillment order: a location, a delivery type and its lines (input order). */
export interface RoutedGroup<L extends RoutableLine> {
  locationId: string;
  deliveryType: DeliveryMethodType;
  lines: RoutedLine<L>[];
  /** True when any line in the group is flagged insufficientStock. */
  insufficientStock: boolean;
}

/** Input for routeLines. */
export interface RouteLinesInput<L extends RoutableLine> {
  lines: readonly L[];
  locations: readonly RoutingLocation[];
  stock: StockMap;
  /** Set for pickup orders: every shippable line goes to this location as PICK_UP. */
  pickupLocationId?: string | null;
  /**
   * False keeps a line whole even when only several locations together hold it (it is then flagged as
   * before). For callers whose write shape has one shipment per line — see `orders/edit.ts`.
   * Default true.
   */
  splitLines?: boolean;
}

/** Where one line, or one part of a split line, was placed. */
interface Placement {
  locationId: string;
  /** Units placed here; the parts of one line add up to its quantity. */
  quantity: number;
  insufficientStock: boolean;
}

/** Assign every line to a location and return fulfillment groups in a deterministic order. */
export function routeLines<L extends RoutableLine>(input: RouteLinesInput<L>): RoutedGroup<L>[] {
  input.lines.forEach(assertValidLine);
  if (input.lines.length === 0) return [];

  const shippable = input.lines.filter((l) => l.requiresShipping);
  const nonShippable = input.lines.filter((l) => !l.requiresShipping);
  const ledger = new StockLedger(input.stock);

  // NONE lines are pinned to the default location, so they claim its stock before shippable lines choose.
  const none =
    nonShippable.length > 0 ? routeToLocation(nonShippable, defaultLocation(input.locations).id, "NONE", ledger) : null;
  const shipping = shippable.length > 0 ? routeShippable(shippable, input, ledger) : [];
  return none ? [...shipping, none] : shipping;
}

/** Sort locations by fulfillmentPriority, then default first, then id. Returns a new array. */
export function rankLocations<T extends RoutingLocation>(locations: readonly T[]): T[] {
  return [...locations].sort(
    (a, b) =>
      a.fulfillmentPriority - b.fulfillmentPriority ||
      Number(b.isDefault) - Number(a.isDefault) ||
      compareIds(a.id, b.id),
  );
}

/** True when `locationId` has enough available stock for every shippable, stock-needing line (summed per item). */
export function canSupplyAll(lines: readonly RoutableLine[], locationId: string, stock: StockMap): boolean {
  for (const [itemId, needed] of demandByItem(lines)) {
    if (availableAt(stock, itemId, locationId) < needed) return false;
  }
  return true;
}

/** Build a StockMap from InventoryLevel-like rows; repeated (item, location) rows are summed. */
export function indexStock(levels: readonly StockLevel[]): StockMap {
  // null-prototype objects: ids are only ever data keys, never inherited properties
  const map: Record<string, Record<string, number>> = Object.create(null);
  for (const { inventoryItemId, locationId, available } of levels) {
    const byLocation = (map[inventoryItemId] ??= Object.create(null) as Record<string, number>);
    byLocation[locationId] = (byLocation[locationId] ?? 0) + available;
  }
  return map;
}

/** Route the shippable lines: pickup, single location, or per-line split. */
function routeShippable<L extends RoutableLine>(
  lines: readonly L[],
  input: RouteLinesInput<L>,
  ledger: StockLedger,
): RoutedGroup<L>[] {
  if (input.pickupLocationId) return [routeToLocation(lines, input.pickupLocationId, "PICK_UP", ledger)];

  const candidates = routingCandidates(input.locations);
  const demand = demandByItem(lines);
  const single = candidates.find((c) => [...demand].every(([itemId, q]) => ledger.remaining(itemId, c.id) >= q));
  if (single) return [routeToLocation(lines, single.id, "SHIPPING", ledger)];

  return routeAcrossLocations(lines, candidates, ledger, input.splitLines ?? true);
}

/** Send every line to one location (pickup, NONE, or a covering location); lines it cannot supply are flagged. */
function routeToLocation<L extends RoutableLine>(
  lines: readonly L[],
  locationId: string,
  deliveryType: DeliveryMethodType,
  ledger: StockLedger,
): RoutedGroup<L> {
  const routed = lines.map((l) => {
    if (!needsStock(l)) return withFlag(l, false);
    const short = ledger.remaining(l.inventoryItemId, locationId) < l.quantity;
    ledger.take(l.inventoryItemId, locationId, l.quantity);
    return withFlag(l, short);
  });
  return makeGroup(locationId, deliveryType, routed);
}

/** Per-line placement across ranked candidates (splitting where needed), then groups in rank order. */
function routeAcrossLocations<L extends RoutableLine>(
  lines: readonly L[],
  candidates: readonly RoutingLocation[],
  ledger: StockLedger,
  allowSplit: boolean,
): RoutedGroup<L>[] {
  const placements = new Map<number, Placement[]>();

  for (const entries of stockLinesByItem(lines).values()) placeItemLines(entries, candidates, ledger, placements, allowSplit);
  const joinId = firstUsedLocationId(candidates, placements) ?? candidates[0].id;
  lines.forEach((l, i) => {
    if (!placements.has(i)) placements.set(i, [{ locationId: joinId, quantity: l.quantity, insufficientStock: false }]);
  });

  return candidates.flatMap((c) => {
    const routed = lines.flatMap((l, i) => placements.get(i)!.filter((p) => p.locationId === c.id).map((p) => withPlacement(l, p)));
    return routed.length > 0 ? [makeGroup(c.id, "SHIPPING", routed)] : [];
  });
}

/** A stock-needing line and its index in the shippable input. */
interface StockLine {
  index: number;
  line: RoutableLine & { inventoryItemId: string };
}

/** Upper bound on search steps per item; past it we fall back to first-fit (still deterministic). */
const SEARCH_BUDGET = 10_000;

/** Stock-needing lines grouped by inventory item (items in first-seen order, lines in input order). */
function stockLinesByItem(lines: readonly RoutableLine[]): Map<string, StockLine[]> {
  const byItem = new Map<string, StockLine[]>();
  lines.forEach((line, index) => {
    if (!needsStock(line)) return;
    const entries = byItem.get(line.inventoryItemId) ?? [];
    entries.push({ index, line });
    byItem.set(line.inventoryItemId, entries);
  });
  return byItem;
}

/**
 * Place one item's lines: a shortfall-free whole-line assignment when one exists, else a split over the
 * candidates while they hold the units together, else first-fit with flags.
 */
function placeItemLines(
  entries: readonly StockLine[],
  candidates: readonly RoutingLocation[],
  ledger: StockLedger,
  placements: Map<number, Placement[]>,
  allowSplit: boolean,
): void {
  const full = findFullAssignment(entries, candidates, ledger);
  if (full) {
    entries.forEach((e, k) => {
      ledger.take(e.line.inventoryItemId, full[k], e.line.quantity);
      placements.set(e.index, [{ locationId: full[k], quantity: e.line.quantity, insufficientStock: false }]);
    });
    return;
  }
  if (allowSplit && candidatesHoldAll(entries, candidates, ledger)) {
    for (const e of entries) placements.set(e.index, takeAcrossCandidates(e.line, candidates, ledger));
    return;
  }
  for (const e of entries) placements.set(e.index, [placeTrackedLine(e.line, candidates, ledger)]);
}

/** True when the candidates still hold, between them, every unit this item's lines need. */
function candidatesHoldAll(entries: readonly StockLine[], candidates: readonly RoutingLocation[], ledger: StockLedger): boolean {
  const itemId = entries[0].line.inventoryItemId;
  const capacity = candidates.reduce((sum, c) => sum + Math.max(0, ledger.remaining(itemId, c.id)), 0);
  return capacity >= entries.reduce((sum, e) => sum + e.line.quantity, 0);
}

/**
 * One line's units over the candidates: whole at the first candidate that can take it (exactly what
 * placeTrackedLine would answer, so a line that fits somewhere never gains a shipment), otherwise taken
 * in rank order until the line is covered.
 *
 * Only called when `candidatesHoldAll`, and that precondition is what guarantees the loop covers the
 * line: capacity is Σ max(0, remaining) over the candidates, every take below is bounded by the same
 * max(0, remaining), so the units left over the item's lines can never run out early. A remainder here
 * would mean that invariant broke, and there is no honest answer to fall back on — flagging the rest at
 * the top candidate would reserve part of the line at one location and oversell another for an order the
 * caller is about to refuse, which is exactly what this file's header promises never to do. So it throws.
 */
function takeAcrossCandidates(
  l: RoutableLine & { inventoryItemId: string },
  candidates: readonly RoutingLocation[],
  ledger: StockLedger,
): Placement[] {
  const whole = candidates.find((c) => ledger.remaining(l.inventoryItemId, c.id) >= l.quantity);
  if (whole) {
    ledger.take(l.inventoryItemId, whole.id, l.quantity);
    return [{ locationId: whole.id, quantity: l.quantity, insufficientStock: false }];
  }
  const parts: Placement[] = [];
  let left = l.quantity;
  for (const c of candidates) {
    if (left === 0) break;
    const take = Math.min(left, Math.max(0, ledger.remaining(l.inventoryItemId, c.id)));
    if (take === 0) continue;
    ledger.take(l.inventoryItemId, c.id, take);
    parts.push({ locationId: c.id, quantity: take, insufficientStock: false });
    left -= take;
  }
  if (left > 0) {
    throw new Error(`routeLines: the candidates were short ${left} of item ${l.inventoryItemId} after candidatesHoldAll said they held it`);
  }
  return parts;
}

/**
 * Location ids covering every line of one item without a shortfall, or null (none exists / budget spent).
 * Depth-first in line order with candidates in rank order, so the first answer found is exactly what
 * first-fit would pick whenever first-fit succeeds; it only differs when first-fit would flag a line.
 */
function findFullAssignment(
  entries: readonly StockLine[],
  candidates: readonly RoutingLocation[],
  ledger: StockLedger,
): string[] | null {
  const itemId = entries[0].line.inventoryItemId;
  const left = candidates.map((c) => ledger.remaining(itemId, c.id));
  const quantities = entries.map((e) => e.line.quantity);
  const capacity = left.reduce((sum, n) => sum + Math.max(0, n), 0);
  const largest = Math.max(...left);
  if (quantities.reduce((a, b) => a + b, 0) > capacity || quantities.some((q) => q > largest)) return null;

  const chosen: number[] = [];
  let budget = SEARCH_BUDGET;
  const search = (k: number): boolean => {
    if (k === quantities.length) return true;
    for (let c = 0; c < left.length; c++) {
      if (--budget < 0) return false;
      if (left[c] < quantities[k]) continue;
      left[c] -= quantities[k];
      chosen.push(c);
      if (search(k + 1)) return true;
      left[c] += quantities[k];
      chosen.pop();
    }
    return false;
  };
  return search(0) ? chosen.map((c) => candidates[c].id) : null;
}

/** First candidate with enough remaining stock, else the top candidate with a shortfall flag. */
function placeTrackedLine(
  l: RoutableLine & { inventoryItemId: string },
  candidates: readonly RoutingLocation[],
  ledger: StockLedger,
): Placement {
  const fit = candidates.find((c) => ledger.remaining(l.inventoryItemId, c.id) >= l.quantity);
  const target = fit ?? candidates[0];
  ledger.take(l.inventoryItemId, target.id, l.quantity);
  return { locationId: target.id, quantity: l.quantity, insufficientStock: !fit };
}

/** Highest-ranked candidate that already received a line (or part of one). */
function firstUsedLocationId(candidates: readonly RoutingLocation[], placements: Map<number, Placement[]>): string | undefined {
  const used = new Set([...placements.values()].flat().map((p) => p.locationId));
  return candidates.find((c) => used.has(c.id))?.id;
}

/** Active, online-fulfilling locations in rank order; falls back to the default location. */
function routingCandidates(locations: readonly RoutingLocation[]): RoutingLocation[] {
  const ranked = rankLocations(locations.filter((l) => l.isActive && l.fulfillsOnlineOrders));
  return ranked.length > 0 ? ranked : [defaultLocation(locations)];
}

/** The store's default location (active default, any default, first active, first); throws when there are none. */
function defaultLocation(locations: readonly RoutingLocation[]): RoutingLocation {
  const ranked = rankLocations(locations);
  const found =
    ranked.find((l) => l.isDefault && l.isActive) ??
    ranked.find((l) => l.isDefault) ??
    ranked.find((l) => l.isActive) ??
    ranked[0];
  if (!found) throw new Error("routeLines: the store has no locations to route lines to");
  return found;
}

/** Total quantity needed per inventory item for shippable, stock-needing lines. */
function demandByItem(lines: readonly RoutableLine[]): Map<string, number> {
  const demand = new Map<string, number>();
  for (const l of lines) {
    if (l.requiresShipping && needsStock(l)) {
      demand.set(l.inventoryItemId, (demand.get(l.inventoryItemId) ?? 0) + l.quantity);
    }
  }
  return demand;
}

/** A line needs stock when it is tracked, has an inventory item and a positive quantity. */
function needsStock(l: RoutableLine): l is RoutableLine & { inventoryItemId: string } {
  return l.tracked && l.inventoryItemId !== null && l.quantity > 0;
}

/** Read `available` for an item at a location; missing → 0. */
function availableAt(stock: StockMap, itemId: string, locationId: string): number {
  const byLocation = Object.hasOwn(stock, itemId) ? stock[itemId] : undefined;
  const value = byLocation && Object.hasOwn(byLocation, locationId) ? byLocation[locationId] : 0;
  return Number.isFinite(value) ? value : 0;
}

/** Remaining stock while lines are being placed (copy-on-read from the StockMap). */
class StockLedger {
  private readonly taken = new Map<string, number>();
  constructor(private readonly stock: StockMap) {}

  /** Units still available at the location after earlier placements. */
  remaining(itemId: string, locationId: string): number {
    return availableAt(this.stock, itemId, locationId) - (this.taken.get(ledgerKey(itemId, locationId)) ?? 0);
  }

  /** Consume units (may drive the remaining count negative for a flagged line). */
  take(itemId: string, locationId: string, quantity: number): void {
    const key = ledgerKey(itemId, locationId);
    this.taken.set(key, (this.taken.get(key) ?? 0) + quantity);
  }
}

/** Composite key for (item, location). */
function ledgerKey(itemId: string, locationId: string): string {
  return `${itemId}\u0000${locationId}`;
}

/** Copy a line and attach the shortfall flag. */
function withFlag<L extends RoutableLine>(l: L, insufficientStock: boolean): RoutedLine<L> {
  return { ...l, insufficientStock };
}

/** Copy a line for one placement: the units placed there (the whole line unless it was split) and the flag. */
function withPlacement<L extends RoutableLine>(l: L, p: Placement): RoutedLine<L> {
  return { ...l, quantity: p.quantity, insufficientStock: p.insufficientStock };
}

/** Build a group and derive its aggregate flag. */
function makeGroup<L extends RoutableLine>(
  locationId: string,
  deliveryType: DeliveryMethodType,
  lines: RoutedLine<L>[],
): RoutedGroup<L> {
  return { locationId, deliveryType, lines, insufficientStock: lines.some((l) => l.insufficientStock) };
}

/** Locale-independent id comparison. */
function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Quantities must be non-negative integers. */
function assertValidLine(l: RoutableLine): void {
  if (!Number.isSafeInteger(l.quantity) || l.quantity < 0) {
    throw new RangeError(`routeLines: quantity must be a non-negative integer, got ${l.quantity}`);
  }
}
