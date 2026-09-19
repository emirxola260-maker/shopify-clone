/**
 * Returns engine — docs/PLAN.md Appendix P.
 *
 * Pure derivations the returns service and the order screens share:
 *  - returnableQuantity()          units of an order line a customer can still send back
 *  - restockableFulfilledUnits()   shipped units a refund may still put back into stock itself
 *  - takeFromShipments()           which parcel each of those units left in, oldest parcel first
 *  - shipmentLocations()           those parcels collapsed to one entry per shelf
 *  - nextReturnStatus()            the Return transition function
 *  - returnIsFullyReceived()       the auto-close rule
 *
 * No I/O, no clock, no Prisma types, and no money: a return moves units, and the refund engine
 * (Appendix E) moves the money. Imported by client components, so nothing server-only may creep in.
 */

import { OrderStatusError } from "./order-status";

// ---------------------------------------------------------------------------
// Vocabulary (string unions mirroring prisma/schema.prisma)
// ---------------------------------------------------------------------------

export const RETURN_STATUSES = ["REQUESTED", "OPEN", "CLOSED", "DECLINED"] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];

export const RETURN_EVENTS = ["APPROVE", "DECLINE", "RECEIVE", "CLOSE"] as const;
export type ReturnEvent = (typeof RETURN_EVENTS)[number];

export const RETURN_STATUS_LABELS: Readonly<Record<ReturnStatus, string>> = {
  REQUESTED: "Requested",
  OPEN: "Open",
  CLOSED: "Closed",
  DECLINED: "Declined",
};

export function returnStatusLabel(status: ReturnStatus): string {
  return RETURN_STATUS_LABELS[status] ?? status;
}

/** Why the customer is sending the items back, in the order the "Return items" select offers them. */
export const RETURN_REASONS = ["SIZE_TOO_SMALL", "SIZE_TOO_LARGE", "UNWANTED", "NOT_AS_DESCRIBED", "WRONG_ITEM", "DEFECTIVE", "STYLE", "COLOR", "OTHER", "UNKNOWN"] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];

export const RETURN_REASON_LABELS: Readonly<Record<ReturnReason, string>> = {
  SIZE_TOO_SMALL: "Size was too small",
  SIZE_TOO_LARGE: "Size was too large",
  UNWANTED: "Not wanted any more",
  NOT_AS_DESCRIBED: "Not as described",
  WRONG_ITEM: "Wrong item sent",
  DEFECTIVE: "Damaged or defective",
  STYLE: "Style",
  COLOR: "Color",
  OTHER: "Other",
  UNKNOWN: "Not given",
};

export function returnReasonLabel(reason: string): string {
  return RETURN_REASON_LABELS[reason as ReturnReason] ?? reason;
}

export const RETURN_DECLINE_REASONS = ["FINAL_SALE", "RETURN_PERIOD_ENDED", "OTHER"] as const;
export type ReturnDeclineReason = (typeof RETURN_DECLINE_REASONS)[number];

export const RETURN_DECLINE_REASON_LABELS: Readonly<Record<ReturnDeclineReason, string>> = {
  FINAL_SALE: "Final sale",
  RETURN_PERIOD_ENDED: "Return period ended",
  OTHER: "Other",
};

export function returnDeclineReasonLabel(reason: string): string {
  return RETURN_DECLINE_REASON_LABELS[reason as ReturnDeclineReason] ?? reason;
}

/** What happens to a unit when it arrives: back on the shelf, into damaged stock, or nowhere. */
export const RETURN_DISPOSITIONS = ["RESTOCK", "DAMAGED", "NONE"] as const;
export type ReturnDisposition = (typeof RETURN_DISPOSITIONS)[number];

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** The event is not allowed from the return's current status. */
export class IllegalReturnTransitionError extends OrderStatusError {
  readonly from: ReturnStatus;
  readonly event: ReturnEvent;
  constructor(from: ReturnStatus, event: ReturnEvent) {
    super("ILLEGAL_TRANSITION", `Cannot apply ${event} to a return that is ${from}`);
    this.name = "IllegalReturnTransitionError";
    this.from = from;
    this.event = event;
  }
}

// ---------------------------------------------------------------------------
// Quantities
// ---------------------------------------------------------------------------

/** One return's units of one order line, as the quantity rules see them. */
export type ReturnLineState = {
  lineItemId: string;
  /** units the customer said they are sending back */
  quantity: number;
  /** units that actually arrived */
  receivedQuantity: number;
  /** of the received units, how many went back into `available` */
  restockedQuantity: number;
  /** of the received units, how many went into `damaged` */
  damagedQuantity: number;
  /** units already covered by a refund linked to this return */
  refundedQuantity: number;
};

export type ReturnState = {
  status: ReturnStatus;
  lines: ReturnLineState[];
};

/** One order line as the return rules see it. */
export type ReturnableLine = {
  lineItemId: string;
  /** units ordered */
  quantity: number;
  /** units that shipped */
  fulfilledQuantity: number;
  /** units refunded so far, shipped or not */
  refundedQuantity: number;
  /** units still sitting on an open fulfillment order: neither shipped nor taken off the order */
  openRemaining: number;
};

const sumLines = (returns: readonly ReturnState[], lineItemId: string, of: (l: ReturnLineState) => number) =>
  returns.reduce((total, r) => total + r.lines.filter((l) => l.lineItemId === lineItemId).reduce((s, l) => s + of(l), 0), 0);

/**
 * Units of a line this return still holds out of the returnable pool.
 *
 * While it is REQUESTED or OPEN it holds everything it asked for, so two returns cannot claim the
 * same unit. Once it is CLOSED it holds only what actually happened — units that arrived or were
 * paid for — so closing a return the customer never posted hands the units back and a real return
 * can be recorded later. A DECLINED return holds nothing.
 */
export function unitsHeldByReturn(r: ReturnState, lineItemId: string): number {
  if (r.status === "DECLINED") return 0;
  const lines = r.lines.filter((l) => l.lineItemId === lineItemId);
  if (r.status === "CLOSED") return lines.reduce((s, l) => s + Math.max(l.receivedQuantity, l.refundedQuantity), 0);
  return lines.reduce((s, l) => s + l.quantity, 0);
}

/**
 * Units of a line this return holds that are *still on the order*.
 *
 * A refund settled through the return has already decremented `LineItem.currentQuantity`, so
 * subtracting those units from it a second time counts them twice — which is how a settled return
 * made a line that still had unshipped units look untouchable. Only units the return holds and the
 * order still carries are spoken for.
 */
export function unitsHeldOnOrder(r: ReturnState, lineItemId: string): number {
  const refunded = r.lines.filter((l) => l.lineItemId === lineItemId).reduce((s, l) => s + l.refundedQuantity, 0);
  return Math.max(0, unitsHeldByReturn(r, lineItemId) - refunded);
}

/**
 * Units of a refund that came off shipped stock rather than off an open fulfillment order.
 * `refundedQuantity` alone cannot tell the two apart, so the line's open remaining quantity
 * says how many of the ordered units are still waiting to ship; whatever is neither shipped nor
 * waiting was removed from the order by an earlier refund.
 */
export function refundedFulfilledUnits(line: ReturnableLine): number {
  const removedBeforeShipping = Math.max(0, line.quantity - line.fulfilledQuantity - line.openRemaining);
  return Math.max(0, line.refundedQuantity - removedBeforeShipping);
}

/**
 * How many units of this line the customer can still be recorded as returning: shipped units,
 * minus what live returns already hold, minus shipped units a plain refund already sent back
 * (a refund made through a return is not counted twice — the return holds those units itself).
 *
 * Floored at 0 because cancelling a fulfillment lowers `fulfilledQuantity` under an existing
 * return; nothing may throw because a return exists.
 */
export function returnableQuantity(line: ReturnableLine, returns: readonly ReturnState[]): number {
  const held = returns.reduce((s, r) => s + unitsHeldByReturn(r, line.lineItemId), 0);
  const throughReturns = sumLines(
    returns.filter((r) => r.status !== "DECLINED"),
    line.lineItemId,
    (l) => l.refundedQuantity,
  );
  const refundedElsewhere = Math.max(0, refundedFulfilledUnits(line) - throughReturns);
  return Math.max(0, line.fulfilledQuantity - held - refundedElsewhere);
}

/**
 * Shipped units a refund may still put back into stock itself (restockType RETURN).
 *
 * A return restocks at receipt, so those units are already on the shelf: refunding them again with
 * "Restock" ticked would double the stock. Units a return has already disposed of are taken out of
 * the pool until the refund that settles them arrives, which is why the return's own refunded units
 * are added back.
 *
 * A refund made outside a return (no returnId) leaves no trace of *which* shipped unit it settled,
 * so the pool keeps assuming it was one still with the customer. The other reading — that it
 * settled a unit the receipt had already put back — would free that unit for a second restock, and
 * a run of such refunds could add more to `available` than ever shipped. Being one unit too strict
 * shows the merchant a message; being one unit too loose invents stock nobody can find.
 */
export function restockableFulfilledUnits(line: ReturnableLine, returns: readonly ReturnState[]): number {
  const left = Math.max(0, line.fulfilledQuantity - refundedFulfilledUnits(line));
  const disposed = sumLines(returns, line.lineItemId, (l) => l.restockedQuantity + l.damagedQuantity);
  const settled = sumLines(returns, line.lineItemId, (l) => l.refundedQuantity);
  return Math.max(0, left - Math.max(0, disposed - settled));
}

// ---------------------------------------------------------------------------
// Shipments: which parcel a shipped unit left in
// ---------------------------------------------------------------------------

/** One parcel that carried units of a line: a `Fulfillment`, seen from the line's side. */
export type LineShipment = {
  /** the caller's handle on this parcel — a `Fulfillment` id, or its `FulfillmentLineItem` id */
  id: string;
  /** the location the parcel shipped from (`Fulfillment.locationId`) */
  locationId: string;
  /** units of this line in that parcel */
  quantity: number;
};

/**
 * Parcels oldest first, ties broken by id.
 *
 * Both callers of `takeFromShipments` sort with this, so two shipments written in the same
 * millisecond cannot be walked in one order by the order page and the other by the refund service.
 */
export const byShipmentAge = <T extends { id: string; createdAt: Date }>(a: T, b: T) =>
  a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Attribute units of a line to the parcels that carried them, oldest parcel first.
 *
 * `alreadyTaken` units are passed over before anything is taken — the shipped units earlier refunds
 * already claimed, attributed the same way — and then `units` are taken from what is left. Parcels
 * that give nothing are left out; the rest keep the order they were given in, and a parcel appears
 * once, so a caller that wants one movement per location sums by location itself.
 *
 * One walk, two callers: the order page strikes refunded units off the Fulfillments card with it,
 * and the refund service decides with it where restocked units go back. They have to agree — a unit
 * the screen shows as refunded out of the annex's parcel is the unit whose stock goes back to the
 * annex — and the only way to be sure of that is to run the same walk.
 *
 * Nothing here knows about returns received at a location of the merchant's choosing: those units
 * moved at receipt, and `restockableFulfilledUnits` keeps them out of the pool this splits.
 */
export function takeFromShipments(shipments: readonly LineShipment[], units: number, alreadyTaken = 0): LineShipment[] {
  let skip = Math.max(0, alreadyTaken);
  let left = Math.max(0, units);
  const taken: LineShipment[] = [];
  for (const s of shipments) {
    if (left <= 0) break;
    const carried = Math.max(0, s.quantity);
    const passed = Math.min(skip, carried);
    skip -= passed;
    const take = Math.min(left, carried - passed);
    if (take <= 0) continue;
    left -= take;
    taken.push({ id: s.id, locationId: s.locationId, quantity: take });
  }
  return taken;
}

/**
 * Parcels collapsed to the shelves they shipped from, first appearance first: two parcels from one
 * location are one place for stock to go back to.
 *
 * The third thing the walk's two callers have to agree on. `createRefund` writes one inventory
 * movement per entry, the refund screen names the same entries in the same order, and "exactly one
 * entry" is what decides whether a line gets a location dropdown at all.
 */
export function shipmentLocations(shipments: readonly { locationId: string; quantity: number }[]): { locationId: string; quantity: number }[] {
  const out: { locationId: string; quantity: number }[] = [];
  for (const s of shipments) {
    const at = out.find((x) => x.locationId === s.locationId);
    if (at) at.quantity += s.quantity;
    else out.push({ locationId: s.locationId, quantity: s.quantity });
  }
  return out;
}

/** Units of a line that a return has already put back into `available` (for the refund screen's note). */
export function restockedByReturns(lineItemId: string, returns: readonly ReturnState[]): number {
  return sumLines(returns, lineItemId, (l) => l.restockedQuantity);
}

/** Units of a return line still to arrive. */
export function outstandingUnits(line: Pick<ReturnLineState, "quantity" | "receivedQuantity">): number {
  return Math.max(0, line.quantity - line.receivedQuantity);
}

/** Units of a return line a refund linked to that return may still cover. */
export function refundableUnits(line: Pick<ReturnLineState, "quantity" | "refundedQuantity">): number {
  return Math.max(0, line.quantity - line.refundedQuantity);
}

/** Every unit the customer said they would send back has arrived: the return closes itself. */
export function returnIsFullyReceived(lines: readonly Pick<ReturnLineState, "quantity" | "receivedQuantity">[]): boolean {
  return lines.length > 0 && lines.every((l) => l.receivedQuantity >= l.quantity);
}

// ---------------------------------------------------------------------------
// Status machine
// ---------------------------------------------------------------------------

const TRANSITIONS: Record<ReturnEvent, Partial<Record<ReturnStatus, ReturnStatus>>> = {
  // staff recorded a request the customer made, and now agree to it
  APPROVE: { REQUESTED: "OPEN" },
  DECLINE: { REQUESTED: "DECLINED" },
  // receiving does not close a return by itself; receiveReturnItems closes it when nothing is left
  RECEIVE: { OPEN: "OPEN" },
  // there is no CANCELLED status: a return nothing came back on is closed, which frees its units
  CLOSE: { OPEN: "CLOSED" },
};

export function nextReturnStatus(from: ReturnStatus, event: ReturnEvent): ReturnStatus {
  const to = TRANSITIONS[event]?.[from];
  if (!to) throw new IllegalReturnTransitionError(from, event);
  return to;
}
