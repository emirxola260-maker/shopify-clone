import { describe, expect, it } from "vitest";
import {
  IllegalReturnTransitionError,
  byShipmentAge,
  nextReturnStatus,
  outstandingUnits,
  refundableUnits,
  refundedFulfilledUnits,
  restockableFulfilledUnits,
  restockedByReturns,
  returnIsFullyReceived,
  returnReasonLabel,
  returnStatusLabel,
  returnableQuantity,
  shipmentLocations,
  takeFromShipments,
  unitsHeldByReturn,
  type LineShipment,
  type ReturnLineState,
  type ReturnState,
  type ReturnableLine,
} from "@/lib/commerce/returns";

/**
 * The returns engine (docs/PLAN.md Appendix P). Every number here is units; money belongs to the
 * refund engine. The line is always "TEE": a 3-unit order line in different shipped/refunded states.
 */

const LINE = "TEE";

const line = (over: Partial<ReturnableLine> = {}): ReturnableLine => ({
  lineItemId: LINE,
  quantity: 3,
  fulfilledQuantity: 3,
  refundedQuantity: 0,
  openRemaining: 0,
  ...over,
});

const returnLine = (over: Partial<ReturnLineState> = {}): ReturnLineState => ({
  lineItemId: LINE,
  quantity: 1,
  receivedQuantity: 0,
  restockedQuantity: 0,
  damagedQuantity: 0,
  refundedQuantity: 0,
  ...over,
});

const aReturn = (status: ReturnState["status"], ...lines: Partial<ReturnLineState>[]): ReturnState => ({
  status,
  lines: lines.length ? lines.map((l) => returnLine(l)) : [returnLine()],
});

describe("returnableQuantity", () => {
  it("is zero while nothing has shipped", () => {
    expect(returnableQuantity(line({ fulfilledQuantity: 0, openRemaining: 3 }), [])).toBe(0);
  });

  it("counts shipped units, less what an open return already holds", () => {
    expect(returnableQuantity(line(), [])).toBe(3);
    expect(returnableQuantity(line(), [aReturn("OPEN", { quantity: 1 })])).toBe(2);
    expect(returnableQuantity(line(), [aReturn("REQUESTED", { quantity: 2 })])).toBe(1);
  });

  it("gives the units back when the return is declined", () => {
    expect(returnableQuantity(line(), [aReturn("DECLINED", { quantity: 2 })])).toBe(3);
  });

  it("holds only what arrived (or was paid for) once a return is closed", () => {
    // closing a return the customer never posted must not make those units unreturnable for good
    expect(returnableQuantity(line(), [aReturn("CLOSED", { quantity: 2, receivedQuantity: 0 })])).toBe(3);
    expect(returnableQuantity(line(), [aReturn("CLOSED", { quantity: 2, receivedQuantity: 1, restockedQuantity: 1 })])).toBe(2);
    // refunded without ever arriving: the money settled those units, so they stay held
    expect(returnableQuantity(line(), [aReturn("CLOSED", { quantity: 2, receivedQuantity: 0, refundedQuantity: 2 })])).toBe(1);
  });

  it("subtracts a plain refund of shipped units", () => {
    expect(returnableQuantity(line({ refundedQuantity: 1 }), [])).toBe(2);
  });

  it("does not subtract a refund twice when it settled a return", () => {
    // the return holds the unit and the refund reports it: one unit gone, not two
    const settled = aReturn("CLOSED", { quantity: 1, receivedQuantity: 1, restockedQuantity: 1, refundedQuantity: 1 });
    expect(returnableQuantity(line({ refundedQuantity: 1 }), [settled])).toBe(2);
  });

  it("ignores refunded units that were removed before they shipped", () => {
    // 3 ordered, 2 shipped, the third still waiting; a refund took the waiting unit off the order
    const removed = line({ quantity: 3, fulfilledQuantity: 2, refundedQuantity: 1, openRemaining: 0 });
    expect(refundedFulfilledUnits(removed)).toBe(0);
    expect(returnableQuantity(removed, [])).toBe(2);
  });

  it("counts a refund of shipped units while other units are still waiting to ship", () => {
    // 3 ordered, 2 shipped and refunded, 1 still on the open fulfillment order
    const partly = line({ quantity: 3, fulfilledQuantity: 2, refundedQuantity: 2, openRemaining: 1 });
    expect(refundedFulfilledUnits(partly)).toBe(2);
    expect(returnableQuantity(partly, [])).toBe(0);
  });

  it("never goes negative when a fulfillment is cancelled under a return", () => {
    const cancelled = line({ fulfilledQuantity: 0, openRemaining: 3 });
    expect(returnableQuantity(cancelled, [aReturn("OPEN", { quantity: 2 })])).toBe(0);
  });

  it("adds up several returns on the same line", () => {
    const returns = [aReturn("OPEN", { quantity: 1 }), aReturn("CLOSED", { quantity: 1, receivedQuantity: 1, restockedQuantity: 1 })];
    expect(returnableQuantity(line(), returns)).toBe(1);
  });
});

describe("unitsHeldByReturn", () => {
  it("holds nothing for another line", () => {
    expect(unitsHeldByReturn(aReturn("OPEN", { quantity: 2 }), "OTHER")).toBe(0);
  });

  it("holds the full requested quantity while the return is live", () => {
    expect(unitsHeldByReturn(aReturn("REQUESTED", { quantity: 2 }), LINE)).toBe(2);
    expect(unitsHeldByReturn(aReturn("OPEN", { quantity: 2, receivedQuantity: 1 }), LINE)).toBe(2);
  });
});

describe("restockableFulfilledUnits", () => {
  it("is every shipped unit that has not been refunded when no return is involved", () => {
    expect(restockableFulfilledUnits(line(), [])).toBe(3);
    expect(restockableFulfilledUnits(line({ refundedQuantity: 1 }), [])).toBe(2);
  });

  it("takes out the units a return has already put back on the shelf", () => {
    // the whole point: a stale refund tab must not restock a received unit a second time
    const received = aReturn("OPEN", { quantity: 1, receivedQuantity: 1, restockedQuantity: 1 });
    expect(restockableFulfilledUnits(line(), [received])).toBe(2);
    expect(restockedByReturns(LINE, [received])).toBe(1);
  });

  it("takes out damaged units too — their stock moved as well", () => {
    const damaged = aReturn("OPEN", { quantity: 1, receivedQuantity: 1, damagedQuantity: 1 });
    expect(restockableFulfilledUnits(line(), [damaged])).toBe(2);
    expect(restockedByReturns(LINE, [damaged])).toBe(0);
  });

  it("leaves the pool alone once the return's refund has settled those units", () => {
    const settled = aReturn("CLOSED", { quantity: 1, receivedQuantity: 1, restockedQuantity: 1, refundedQuantity: 1 });
    expect(restockableFulfilledUnits(line({ refundedQuantity: 1 }), [settled])).toBe(2);
  });

  it("assumes a plain refund settled a unit the shelf does not already have", () => {
    // 3 shipped, 1 returned and restocked, then refunded straight from the order (no returnId, so
    // the return's own refundedQuantity never moves). Nothing records which unit that refund was
    // for, and the pool has to guess: it assumes a unit still with the customer, because guessing
    // the other way would let the next refund restock a unit the receipt already put back.
    const restocked = aReturn("CLOSED", { quantity: 1, receivedQuantity: 1, restockedQuantity: 1 });
    expect(restockableFulfilledUnits(line({ refundedQuantity: 1 }), [restocked])).toBe(1);
  });

  it("is zero when a receipt covers every shipped unit", () => {
    const all = aReturn("OPEN", { quantity: 3, receivedQuantity: 3, restockedQuantity: 3 });
    expect(restockableFulfilledUnits(line(), [all])).toBe(0);
  });
});

describe("takeFromShipments", () => {
  /** 3 units of TEE shipped in two parcels: two out of the warehouse, then one out of the annex. */
  const parcels: LineShipment[] = [
    { id: "F1", locationId: "WAREHOUSE", quantity: 2 },
    { id: "F2", locationId: "ANNEX", quantity: 1 },
  ];

  it("takes units from the oldest parcel first", () => {
    expect(takeFromShipments(parcels, 1)).toEqual([{ id: "F1", locationId: "WAREHOUSE", quantity: 1 }]);
    expect(takeFromShipments(parcels, 2)).toEqual([{ id: "F1", locationId: "WAREHOUSE", quantity: 2 }]);
    expect(takeFromShipments(parcels, 3)).toEqual([
      { id: "F1", locationId: "WAREHOUSE", quantity: 2 },
      { id: "F2", locationId: "ANNEX", quantity: 1 },
    ]);
  });

  it("passes over what an earlier refund already took, in that same order", () => {
    // one unit refunded before: the warehouse still owes one of its two, the annex its own
    expect(takeFromShipments(parcels, 2, 1)).toEqual([
      { id: "F1", locationId: "WAREHOUSE", quantity: 1 },
      { id: "F2", locationId: "ANNEX", quantity: 1 },
    ]);
    // both warehouse units already refunded: the unit left can only be the annex's
    expect(takeFromShipments(parcels, 1, 2)).toEqual([{ id: "F2", locationId: "ANNEX", quantity: 1 }]);
    // the two halves of a split refund add up to the whole, and neither claims the other's parcel
    expect([...takeFromShipments(parcels, 2, 0), ...takeFromShipments(parcels, 1, 2)]).toEqual([
      { id: "F1", locationId: "WAREHOUSE", quantity: 2 },
      { id: "F2", locationId: "ANNEX", quantity: 1 },
    ]);
  });

  it("never gives back more than the parcels carried", () => {
    expect(takeFromShipments(parcels, 5)).toEqual([
      { id: "F1", locationId: "WAREHOUSE", quantity: 2 },
      { id: "F2", locationId: "ANNEX", quantity: 1 },
    ]);
    expect(takeFromShipments(parcels, 2, 3)).toEqual([]);
    expect(takeFromShipments(parcels, 0)).toEqual([]);
    expect(takeFromShipments([], 2)).toEqual([]);
  });

  it("keeps two parcels from the same location apart", () => {
    // the caller sums by location itself; the walk answers per parcel, which is what it knows
    const twice: LineShipment[] = [
      { id: "F1", locationId: "WAREHOUSE", quantity: 1 },
      { id: "F2", locationId: "WAREHOUSE", quantity: 1 },
    ];
    expect(takeFromShipments(twice, 2)).toEqual(twice);
  });

  /**
   * What the refund screen prints under "back to where each parcel shipped from", and what
   * createRefund writes movements for, are the same two calls in the same order. The screen's used
   * to print `shipments` whole — the parcels' entire outstanding contents — which on any partial
   * refund named a location that was going to get nothing.
   */
  it("says where one refund's units are going, not what the parcels still hold", () => {
    const split: LineShipment[] = [
      { id: "F1", locationId: "WAREHOUSE", quantity: 2 },
      { id: "F2", locationId: "ANNEX", quantity: 2 },
    ];
    const going = (units: number) => shipmentLocations(takeFromShipments(split, units));
    // two of four back: both are the warehouse parcel's, and the annex is not mentioned
    expect(going(2)).toEqual([{ locationId: "WAREHOUSE", quantity: 2 }]);
    expect(going(3)).toEqual([
      { locationId: "WAREHOUSE", quantity: 2 },
      { locationId: "ANNEX", quantity: 1 },
    ]);
    expect(going(0)).toEqual([]);
  });

  it("collapses parcels from one shelf into one place for the stock to go", () => {
    const three: LineShipment[] = [
      { id: "F1", locationId: "WAREHOUSE", quantity: 1 },
      { id: "F2", locationId: "ANNEX", quantity: 3 },
      { id: "F3", locationId: "WAREHOUSE", quantity: 2 },
    ];
    expect(shipmentLocations(three)).toEqual([
      // first appearance first, so the oldest parcel's shelf is named first
      { locationId: "WAREHOUSE", quantity: 3 },
      { locationId: "ANNEX", quantity: 3 },
    ]);
    expect(shipmentLocations([])).toEqual([]);
  });

  it("orders parcels by when they shipped, tie-broken by id", () => {
    const early = { id: "b", createdAt: new Date("2026-09-01T10:00:00Z") };
    const late = { id: "a", createdAt: new Date("2026-09-02T10:00:00Z") };
    expect([late, early].sort(byShipmentAge).map((f) => f.id)).toEqual(["b", "a"]);
    // two shipments written in the same millisecond still have one order both callers agree on
    const same = { id: "c", createdAt: new Date("2026-09-01T10:00:00Z") };
    expect([same, early].sort(byShipmentAge).map((f) => f.id)).toEqual(["b", "c"]);
  });
});

describe("per-line helpers", () => {
  it("counts what is still to arrive and what a refund may still cover", () => {
    expect(outstandingUnits({ quantity: 3, receivedQuantity: 1 })).toBe(2);
    expect(outstandingUnits({ quantity: 3, receivedQuantity: 3 })).toBe(0);
    expect(refundableUnits({ quantity: 3, refundedQuantity: 1 })).toBe(2);
  });

  it("closes a return only when every unit has arrived", () => {
    expect(returnIsFullyReceived([{ quantity: 2, receivedQuantity: 2 }])).toBe(true);
    expect(returnIsFullyReceived([{ quantity: 2, receivedQuantity: 1 }])).toBe(false);
    expect(returnIsFullyReceived([{ quantity: 1, receivedQuantity: 1 }, { quantity: 2, receivedQuantity: 1 }])).toBe(false);
    expect(returnIsFullyReceived([])).toBe(false);
  });
});

describe("nextReturnStatus", () => {
  it("walks the legal path", () => {
    expect(nextReturnStatus("REQUESTED", "APPROVE")).toBe("OPEN");
    expect(nextReturnStatus("REQUESTED", "DECLINE")).toBe("DECLINED");
    expect(nextReturnStatus("OPEN", "RECEIVE")).toBe("OPEN");
    expect(nextReturnStatus("OPEN", "CLOSE")).toBe("CLOSED");
  });

  it("refuses everything else", () => {
    for (const [from, event] of [
      ["OPEN", "APPROVE"],
      ["OPEN", "DECLINE"],
      ["CLOSED", "RECEIVE"],
      ["CLOSED", "CLOSE"],
      ["DECLINED", "RECEIVE"],
      ["DECLINED", "APPROVE"],
      ["REQUESTED", "RECEIVE"],
      ["REQUESTED", "CLOSE"],
    ] as const) {
      expect(() => nextReturnStatus(from, event), `${from} + ${event}`).toThrow(IllegalReturnTransitionError);
    }
    const thrown = (() => {
      try {
        nextReturnStatus("CLOSED", "RECEIVE");
      } catch (e) {
        return e as IllegalReturnTransitionError;
      }
    })();
    expect(thrown?.code).toBe("ILLEGAL_TRANSITION");
    expect(thrown?.from).toBe("CLOSED");
    expect(thrown?.event).toBe("RECEIVE");
  });
});

describe("labels", () => {
  it("names every status and reason, and passes through anything unknown", () => {
    expect(returnStatusLabel("REQUESTED")).toBe("Requested");
    expect(returnReasonLabel("SIZE_TOO_SMALL")).toBe("Size was too small");
    expect(returnReasonLabel("MADE_UP")).toBe("MADE_UP");
  });
});
