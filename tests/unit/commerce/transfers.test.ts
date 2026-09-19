import { describe, expect, it } from "vitest";
import {
  deactivateNote,
  legalTransferEvents,
  nextTransferStatus,
  outstandingUnits,
  plural,
  transitFact,
  TRANSFER_STATUSES,
  transferIsEditable,
  transferIsFullyAccounted,
  transferIsInFlight,
  transferReceivedLabel,
  transferSentUnits,
  transferStatusLabel,
  transferTotals,
  type TransferLineState,
  type TransferStatus,
} from "@/lib/commerce/transfers";

/**
 * The transfers engine (docs/PLAN.md Appendix R). Everything here is units — a transfer never
 * touches money — and the whole point of the file is that the transition table and the outstanding
 * arithmetic are decided in one place, so the service and the screens cannot disagree.
 */

const line = (over: Partial<TransferLineState> = {}): TransferLineState => ({
  quantity: 4,
  shippedQuantity: 0,
  receivedQuantity: 0,
  rejectedQuantity: 0,
  ...over,
});

describe("the transition table", () => {
  it("freezes a draft and reopens it, without touching stock either way", () => {
    expect(nextTransferStatus("DRAFT", "SUBMIT")).toBe("PENDING");
    expect(nextTransferStatus("PENDING", "REOPEN")).toBe("DRAFT");
    expect(nextTransferStatus("PENDING", "SUBMIT")).toBeNull();
    expect(nextTransferStatus("DRAFT", "REOPEN")).toBeNull();
  });

  it("ships from either editable state", () => {
    expect(nextTransferStatus("DRAFT", "SHIP")).toBe("IN_TRANSIT");
    expect(nextTransferStatus("PENDING", "SHIP")).toBe("IN_TRANSIT");
    expect(nextTransferStatus("IN_TRANSIT", "SHIP")).toBeNull();
  });

  it("lands a receipt on partially received, or on completed when the last unit is accounted for", () => {
    expect(nextTransferStatus("IN_TRANSIT", "RECEIVE")).toBe("PARTIALLY_RECEIVED");
    expect(nextTransferStatus("IN_TRANSIT", "RECEIVE", { fullyAccounted: false })).toBe("PARTIALLY_RECEIVED");
    expect(nextTransferStatus("IN_TRANSIT", "RECEIVE", { fullyAccounted: true })).toBe("COMPLETED");
    expect(nextTransferStatus("PARTIALLY_RECEIVED", "RECEIVE")).toBe("PARTIALLY_RECEIVED");
    expect(nextTransferStatus("PARTIALLY_RECEIVED", "RECEIVE", { fullyAccounted: true })).toBe("COMPLETED");
    // nothing has shipped, so there is nothing to receive
    expect(nextTransferStatus("DRAFT", "RECEIVE", { fullyAccounted: true })).toBeNull();
    expect(nextTransferStatus("PENDING", "RECEIVE")).toBeNull();
  });

  it("completes from either in-flight state and cancels from the four non-terminal ones", () => {
    expect(nextTransferStatus("IN_TRANSIT", "COMPLETE")).toBe("COMPLETED");
    expect(nextTransferStatus("PARTIALLY_RECEIVED", "COMPLETE")).toBe("COMPLETED");
    expect(nextTransferStatus("DRAFT", "COMPLETE")).toBeNull();
    for (const from of ["DRAFT", "PENDING", "IN_TRANSIT", "PARTIALLY_RECEIVED"] as const) {
      expect(nextTransferStatus(from, "CANCEL")).toBe("CANCELLED");
    }
  });

  it("does nothing at all once a transfer is completed or cancelled", () => {
    for (const from of ["COMPLETED", "CANCELLED"] as const) {
      expect(legalTransferEvents(from)).toEqual([]);
      for (const event of ["SUBMIT", "REOPEN", "SHIP", "RECEIVE", "COMPLETE", "CANCEL"] as const) {
        expect(nextTransferStatus(from, event, { fullyAccounted: true })).toBeNull();
      }
    }
  });

  it("offers each status exactly the actions its screen draws", () => {
    expect(legalTransferEvents("DRAFT")).toEqual(["SUBMIT", "SHIP", "CANCEL"]);
    expect(legalTransferEvents("PENDING")).toEqual(["REOPEN", "SHIP", "CANCEL"]);
    expect(legalTransferEvents("IN_TRANSIT")).toEqual(["RECEIVE", "COMPLETE", "CANCEL"]);
    expect(legalTransferEvents("PARTIALLY_RECEIVED")).toEqual(["RECEIVE", "COMPLETE", "CANCEL"]);
  });
});

describe("what each status means", () => {
  it("names only DRAFT editable and only the two in-flight states in flight", () => {
    const of = <T,>(fn: (s: TransferStatus) => T) => Object.fromEntries(TRANSFER_STATUSES.map((s) => [s, fn(s)]));
    expect(of(transferIsEditable)).toMatchObject({ DRAFT: true, PENDING: false, IN_TRANSIT: false, COMPLETED: false });
    expect(of(transferIsInFlight)).toMatchObject({ DRAFT: false, PENDING: false, IN_TRANSIT: true, PARTIALLY_RECEIVED: true, COMPLETED: false, CANCELLED: false });
  });

  it("labels every status, and falls back to whatever it was handed", () => {
    expect(TRANSFER_STATUSES.map(transferStatusLabel)).toEqual(["Draft", "Pending", "In transit", "Partially received", "Completed", "Cancelled"]);
    expect(transferStatusLabel("SOMETHING_ELSE")).toBe("SOMETHING_ELSE");
  });
});

describe("outstanding units", () => {
  it("counts what left the origin and has not been accounted for", () => {
    expect(outstandingUnits(line({ shippedQuantity: 4, receivedQuantity: 2, rejectedQuantity: 1 }))).toBe(1);
    expect(outstandingUnits(line({ shippedQuantity: 4, receivedQuantity: 3, rejectedQuantity: 1 }))).toBe(0);
    // nothing has shipped, so nothing is on a truck — a draft's quantity is not outstanding
    expect(outstandingUnits(line({ quantity: 9 }))).toBe(0);
  });

  it("never goes negative, whatever the counters say", () => {
    expect(outstandingUnits({ shippedQuantity: 1, receivedQuantity: 5, rejectedQuantity: 0 })).toBe(0);
  });

  it("is fully accounted only when every line is, and never for a transfer with no lines", () => {
    expect(transferIsFullyAccounted([line({ shippedQuantity: 4, receivedQuantity: 4 })])).toBe(true);
    expect(transferIsFullyAccounted([line({ shippedQuantity: 4, receivedQuantity: 3, rejectedQuantity: 1 })])).toBe(true);
    expect(transferIsFullyAccounted([line({ shippedQuantity: 4, receivedQuantity: 4 }), line({ shippedQuantity: 2, receivedQuantity: 1 })])).toBe(false);
    expect(transferIsFullyAccounted([])).toBe(false);
  });
});

describe("totals", () => {
  const lines = [line({ quantity: 4, shippedQuantity: 4, receivedQuantity: 2, rejectedQuantity: 1 }), line({ quantity: 2, shippedQuantity: 2, receivedQuantity: 2 })];

  it("adds the columns up and counts rejects as accounted for", () => {
    expect(transferTotals(lines)).toEqual({ quantity: 6, shipped: 6, received: 4, rejected: 1, accounted: 5, outstanding: 1 });
    // told the status, it stops reporting units in flight on a transfer that has none. Completing
    // short wrote them off and cancelling sent them home; neither touches the line rows, on purpose,
    // because moving them into received or rejected would claim they arrived.
    expect(transferTotals(lines, "IN_TRANSIT").outstanding).toBe(1);
    expect(transferTotals(lines, "PARTIALLY_RECEIVED").outstanding).toBe(1);
    expect(transferTotals(lines, "COMPLETED").outstanding).toBe(0);
    expect(transferTotals(lines, "CANCELLED").outstanding).toBe(0);
    // and it still says what did arrive, either way
    expect(transferTotals(lines, "CANCELLED")).toMatchObject({ quantity: 6, shipped: 6, received: 4, rejected: 1, accounted: 5 });
  });

  it("reads '3 of 4 received', rejects included", () => {
    expect(transferReceivedLabel(transferTotals([line({ quantity: 4, shippedQuantity: 4, receivedQuantity: 2, rejectedQuantity: 1 })]))).toBe("3 of 4 received");
    expect(transferReceivedLabel(transferTotals([line({ quantity: 4, shippedQuantity: 4, receivedQuantity: 3, rejectedQuantity: 1 })]))).toBe("4 of 4 received");
  });

  it("shows the draft's own quantity as 'sent' until something ships", () => {
    expect(transferSentUnits(transferTotals([line({ quantity: 4 })]))).toBe(4);
    // a partial-shipping feature does not exist: what ships is the whole quantity
    expect(transferSentUnits(transferTotals([line({ quantity: 4, shippedQuantity: 4 })]))).toBe(4);
  });

  it("pluralizes the way every timeline entry does", () => {
    expect(plural(1, "item")).toBe("1 item");
    expect(plural(0, "item")).toBe("0 items");
    expect(plural(2, "item")).toBe("2 items");
  });
});

/**
 * What Settings › Locations says beside its Deactivate button while stock is heading for the
 * location. Here rather than in the form because the form is a client component and nothing in this
 * suite renders one: a sentence that lives only in JSX can be inverted with every test still green,
 * and the second branch below is the one that would otherwise be silently wrong.
 */
describe("what a destination's own screen says", () => {
  const transit = (over: Partial<Parameters<typeof transitFact>[0]> = {}) => ({ incomingUnits: 6, committedUnits: 0, openTransfers: 1, ...over });

  it("counts the units and the transfers they ride on, in the singular too", () => {
    expect(transitFact(transit())).toBe("6 units are on their way here on 1 open transfer.");
    expect(transitFact(transit({ incomingUnits: 1 }))).toBe("1 unit is on its way here on 1 open transfer.");
    expect(transitFact(transit({ openTransfers: 2 }))).toBe("6 units are on their way here on 2 open transfers.");
    // a receipt can zero the last open transfer while units are still outstanding elsewhere
    expect(transitFact(transit({ openTransfers: 0 }))).toBe("6 units are on their way here.");
  });

  it("describes a deactivation that will be allowed", () => {
    const note = deactivateNote(transit());
    expect(note).toMatch(/still arrives/);
    expect(note).toMatch(/received or cancelled/);
  });

  /**
   * `setLocationActive` throws "This location has unfulfilled orders. Fulfill or move them first."
   * whenever `sum(committed) > 0` — it is the one deactivation the server genuinely refuses, so the
   * banner must not promise it. This is the whole reason `committedUnits` is on the summary.
   */
  it("says so instead when the server would refuse the deactivation outright", () => {
    const note = deactivateNote(transit({ committedUnits: 2 }));
    expect(note).toMatch(/unfulfilled orders/);
    expect(note).toMatch(/fulfilled or moved/);
    // and it never claims the deactivation will happen
    expect(note).not.toMatch(/Deactivating hides/);
  });
});
