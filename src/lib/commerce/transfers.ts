/**
 * Inventory transfers engine — docs/PLAN.md Appendix R.
 *
 * Pure derivations the transfers service and the transfer screens share:
 *  - nextTransferStatus()        the InventoryTransfer transition function
 *  - legalTransferEvents()       which actions a status offers (what the header renders)
 *  - outstandingUnits()          units of a line that left the origin and have not been accounted for
 *  - transferIsFullyAccounted()  the auto-close rule
 *  - transferTotals()            the "3 of 4 received" line
 *
 * No I/O, no clock, no Prisma types and no money: a transfer moves units between two of the store's
 * own locations. Imported by client components, so nothing server-only may creep in.
 *
 * The invariant everything here rests on: units are conserved. Whatever leaves the origin either
 * arrives at the destination (accepted or rejected) or is written off, and `incoming` — the column
 * a shipment parks them in — is deliberately not a term of on-hand (the `///` comment on
 * `model InventoryLevel` in prisma/schema.prisma, Appendix D, and the `onHand` expression in
 * listInventoryRows). Stock on a truck is a promise, never sellable.
 */

// ---------------------------------------------------------------------------
// Vocabulary (string unions mirroring prisma/schema.prisma)
// ---------------------------------------------------------------------------

export const TRANSFER_STATUSES = ["DRAFT", "PENDING", "IN_TRANSIT", "PARTIALLY_RECEIVED", "COMPLETED", "CANCELLED"] as const;
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];

export const TRANSFER_EVENTS = ["SUBMIT", "REOPEN", "SHIP", "RECEIVE", "COMPLETE", "CANCEL"] as const;
export type TransferEvent = (typeof TRANSFER_EVENTS)[number];

export const TRANSFER_STATUS_LABELS: Readonly<Record<TransferStatus, string>> = {
  DRAFT: "Draft",
  PENDING: "Pending",
  IN_TRANSIT: "In transit",
  PARTIALLY_RECEIVED: "Partially received",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
};

export function transferStatusLabel(status: string): string {
  return TRANSFER_STATUS_LABELS[status as TransferStatus] ?? status;
}

/** The button each event draws, so the header and the refusals use one wording. */
export const TRANSFER_EVENT_LABELS: Readonly<Record<TransferEvent, string>> = {
  SUBMIT: "Mark as pending",
  REOPEN: "Reopen",
  SHIP: "Mark as shipped",
  RECEIVE: "Receive items",
  COMPLETE: "Complete",
  CANCEL: "Cancel",
};

/** Only a DRAFT can be edited; PENDING freezes the lines, and shipping writes them into stock. */
export function transferIsEditable(status: TransferStatus): boolean {
  return status === "DRAFT";
}

/** A transfer that has shipped holds `incoming` at its destination until a terminal path zeroes it. */
export function transferIsInFlight(status: TransferStatus): boolean {
  return status === "IN_TRANSIT" || status === "PARTIALLY_RECEIVED";
}

// ---------------------------------------------------------------------------
// Quantities
// ---------------------------------------------------------------------------

/** One transfer line as the quantity rules see it. */
export type TransferLineState = {
  /** units the merchant means to send */
  quantity: number;
  /** units that actually left the origin (0 until the transfer ships, then = quantity) */
  shippedQuantity: number;
  /** of the shipped units, how many arrived in a sellable state */
  receivedQuantity: number;
  /** of the shipped units, how many arrived damaged (they land in `damaged`, not in `available`) */
  rejectedQuantity: number;
};

/**
 * Units of this line that left the origin and have not been accounted for yet — still on the truck.
 * They sit in the destination's `incoming`, and every terminal path has to move them somewhere:
 * receiving accepts or rejects them, completing writes them off as shrinkage, cancelling sends them
 * home. Miss one and a location's Incoming column grows forever with units that will never arrive.
 */
export function outstandingUnits(line: Pick<TransferLineState, "shippedQuantity" | "receivedQuantity" | "rejectedQuantity">): number {
  return Math.max(0, line.shippedQuantity - line.receivedQuantity - line.rejectedQuantity);
}

/** Every shipped unit has been accepted or rejected: the transfer closes itself. */
export function transferIsFullyAccounted(lines: readonly Pick<TransferLineState, "shippedQuantity" | "receivedQuantity" | "rejectedQuantity">[]): boolean {
  return lines.length > 0 && lines.every((l) => outstandingUnits(l) === 0);
}

export type TransferTotals = {
  /** units the draft asks for */
  quantity: number;
  /** units that left the origin */
  shipped: number;
  received: number;
  rejected: number;
  /** received + rejected: units that arrived at all, which is what "3 of 4 received" counts */
  accounted: number;
  outstanding: number;
};

/**
 * Pass the transfer's status and `outstanding` tells the truth about a terminal one.
 *
 * The line rows keep their mid-flight arithmetic for ever: completing short writes the shortfall off
 * as shrinkage and cancelling sends it home, and neither touches `receivedQuantity` or
 * `rejectedQuantity` — deliberately, because folding written-off units into either would claim they
 * arrived. So `shipped − received − rejected` stays positive on a COMPLETED or CANCELLED transfer
 * while the destination's `incoming` is 0, and a screen reading it says units are on their way to a
 * place that is no longer expecting them. Nothing is in flight unless the status says so.
 */
export function transferTotals(lines: readonly TransferLineState[], status?: TransferStatus): TransferTotals {
  const sum = (of: (l: TransferLineState) => number) => lines.reduce((s, l) => s + of(l), 0);
  const received = sum((l) => l.receivedQuantity);
  const rejected = sum((l) => l.rejectedQuantity);
  return {
    quantity: sum((l) => l.quantity),
    shipped: sum((l) => l.shippedQuantity),
    received,
    rejected,
    accounted: received + rejected,
    outstanding: status && !transferIsInFlight(status) ? 0 : sum(outstandingUnits),
  };
}

/** Units this transfer means to move, or moved: what the list's "4 sent" column shows. */
export function transferSentUnits(totals: Pick<TransferTotals, "quantity" | "shipped">): number {
  return totals.shipped > 0 ? totals.shipped : totals.quantity;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "3 of 4 received", the line the transfer page prints under its status. */
export function transferReceivedLabel(totals: TransferTotals): string {
  return `${totals.accounted} of ${transferSentUnits(totals)} received`;
}

// ---------------------------------------------------------------------------
// What a location's own screen says about stock heading for it
// ---------------------------------------------------------------------------

/** What `locationTransitSummary` (src/server/modules/locations) tells Settings › Locations. */
export type LocationTransit = { incomingUnits: number; committedUnits: number; openTransfers: number };

/** "6 units are on their way here on 1 open transfer." */
export function transitFact(t: LocationTransit): string {
  const on = t.openTransfers > 0 ? ` on ${plural(t.openTransfers, "open transfer")}` : "";
  return `${plural(t.incomingUnits, "unit")} ${t.incomingUnits === 1 ? "is on its" : "are on their"} way here${on}.`;
}

/**
 * What deactivating this location does — and, when it would not be allowed at all, that it would not.
 *
 * Normally deactivating a destination mid-flight is allowed and is the merchant's call: the stock
 * still arrives and the transfer can still be received or cancelled, so the note says what changes
 * rather than arguing. But `setLocationActive` refuses outright while any unit at the location is
 * committed to an unfulfilled order, and a second location that is both receiving a transfer and
 * holding an order is an ordinary Tuesday — a banner promising an outcome the server is about to
 * deny is worse than one that says so first.
 *
 * Copy only. Nothing here gates the button, and `setLocationActive` is unchanged: this is the
 * sentence beside a control, not a second copy of the rule.
 */
export function deactivateNote(t: LocationTransit): string {
  return t.committedUnits > 0
    ? "This location also has stock committed to unfulfilled orders, which have to be fulfilled or moved before it can be deactivated at all."
    : "Deactivating hides this location from fulfillment and from new transfers; the stock still arrives, and those transfers can still be received or cancelled.";
}

// ---------------------------------------------------------------------------
// Status machine
// ---------------------------------------------------------------------------

/**
 * Where each event leads. RECEIVE is the one that depends on the numbers rather than the status
 * alone, so it is resolved in nextTransferStatus() from `fullyAccounted`.
 *
 * There is no "received" status distinct from "completed": a receipt that accounts for every
 * shipped unit closes the transfer, and the page prints "12 of 12 received", so a fully received
 * transfer and a short one the merchant closed are told apart by the numbers rather than by two
 * terminal statuses that would behave identically.
 */
const TRANSITIONS: Record<TransferEvent, Partial<Record<TransferStatus, TransferStatus>>> = {
  // PENDING only freezes the lines; a merchant can ship straight from DRAFT and reopen a PENDING one
  SUBMIT: { DRAFT: "PENDING" },
  REOPEN: { PENDING: "DRAFT" },
  SHIP: { DRAFT: "IN_TRANSIT", PENDING: "IN_TRANSIT" },
  RECEIVE: { IN_TRANSIT: "PARTIALLY_RECEIVED", PARTIALLY_RECEIVED: "PARTIALLY_RECEIVED" },
  COMPLETE: { IN_TRANSIT: "COMPLETED", PARTIALLY_RECEIVED: "COMPLETED" },
  CANCEL: { DRAFT: "CANCELLED", PENDING: "CANCELLED", IN_TRANSIT: "CANCELLED", PARTIALLY_RECEIVED: "CANCELLED" },
};

/**
 * The next status, or null when the event is not allowed from here.
 *
 * Unlike the returns engine this returns null instead of throwing: the service turns it into a
 * worded UserError that names the current status ("A completed transfer can't be cancelled"), which
 * is one fewer error class and a sentence in every refusal.
 */
export function nextTransferStatus(from: TransferStatus, event: TransferEvent, opts: { fullyAccounted?: boolean } = {}): TransferStatus | null {
  const to = TRANSITIONS[event]?.[from];
  if (!to) return null;
  if (event === "RECEIVE" && opts.fullyAccounted) return "COMPLETED";
  return to;
}

/** The events legal from a status, in the order the transfer header offers them. */
export function legalTransferEvents(status: TransferStatus): TransferEvent[] {
  return TRANSFER_EVENTS.filter((event) => TRANSITIONS[event][status] !== undefined);
}
