import { describe, expect, it } from "vitest";
import {
  FINANCIAL_STATUS_LABELS,
  FULFILLMENT_ORDER_EVENTS,
  FULFILLMENT_ORDER_STATUSES,
  FULFILLMENT_STATUS_LABELS,
  IllegalFulfillmentOrderTransitionError,
  OrderStatusError,
  OrderStatusInputError,
  financialAggregates,
  financialStatusLabel,
  fulfillEventFor,
  fulfillmentStatus,
  fulfillmentStatusLabel,
  initialFulfillmentOrderStatus,
  isOpenFulfillmentOrderStatus,
  nextFulfillmentOrderStatus,
  orderCloseReason,
  orderShouldClose,
  type FinancialTotalsInput,
  type FulfillmentOrderEvent,
  type FulfillmentOrderSnapshot,
  type FulfillmentOrderStatus,
  type OrderFinancialStatus,
  type OrderFulfillmentStatus,
  type PaymentTransactionInput,
} from "@/lib/commerce/order-status";

const NOW = new Date("2026-09-13T12:00:00.000Z");
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

function tx(
  id: string,
  kind: PaymentTransactionInput["kind"],
  status: PaymentTransactionInput["status"],
  amount: number,
  parentTransactionId: string | null = null,
  extra: Partial<PaymentTransactionInput> = {},
): PaymentTransactionInput {
  return { id, kind, status, amount, parentTransactionId, ...extra };
}

function totals(totalPrice: number, currentTotalPrice = totalPrice, cancelled = false): FinancialTotalsInput {
  return { totalPrice, currentTotalPrice, cancelled };
}

const ALL_FO_STATUSES: FulfillmentOrderStatus[] = ["OPEN", "IN_PROGRESS", "SCHEDULED", "ON_HOLD", "INCOMPLETE", "CLOSED", "CANCELLED"];
const ALL_FO_EVENTS: FulfillmentOrderEvent[] = [
  "FULFILL_PARTIAL",
  "FULFILL_ALL",
  "HOLD",
  "RELEASE_HOLD",
  "CANCEL_FULFILLMENT",
  "CANCEL_ORDER",
  "SCHEDULE_DUE",
  "REMOVE_UNFULFILLED",
];

// ---------------------------------------------------------------------------
// B.1 financial aggregates
// ---------------------------------------------------------------------------

describe("financialAggregates — sales", () => {
  it("an order with no transactions is PENDING and owes its full current total", () => {
    expect(financialAggregates([], totals(10_000))).toEqual({
      totalReceived: 0,
      totalRefunded: 0,
      totalCapturable: 0,
      netPayment: 0,
      totalOutstanding: 10_000,
      financialStatus: "PENDING",
    });
  });

  it("a manual checkout with a PENDING sale stays PENDING (pending money is not received)", () => {
    const r = financialAggregates([tx("s1", "SALE", "PENDING", 10_000)], totals(10_000));
    expect(r.financialStatus).toBe("PENDING");
    expect(r.totalReceived).toBe(0);
    expect(r.totalOutstanding).toBe(10_000);
  });

  it("an automatic-capture Stripe sale for the full amount is PAID with nothing outstanding", () => {
    expect(financialAggregates([tx("s1", "SALE", "SUCCESS", 10_000)], totals(10_000))).toEqual({
      totalReceived: 10_000,
      totalRefunded: 0,
      totalCapturable: 0,
      netPayment: 10_000,
      totalOutstanding: 0,
      financialStatus: "PAID",
    });
  });

  it("gift cards covering 100% of the order are PAID", () => {
    const r = financialAggregates([tx("g1", "SALE", "SUCCESS", 6_000), tx("g2", "SALE", "SUCCESS", 4_000)], totals(10_000));
    expect(r.financialStatus).toBe("PAID");
    expect(r.totalReceived).toBe(10_000);
    expect(r.totalOutstanding).toBe(0);
  });

  it("a gift-card part payment plus a pending manual remainder is PARTIALLY_PAID", () => {
    const r = financialAggregates([tx("g1", "SALE", "SUCCESS", 3_000), tx("m1", "SALE", "PENDING", 7_000)], totals(10_000));
    expect(r.financialStatus).toBe("PARTIALLY_PAID");
    expect(r.totalReceived).toBe(3_000);
    expect(r.totalOutstanding).toBe(7_000);
  });

  it("admin 'Mark as paid' (the pending sale becomes SUCCESS) is PAID", () => {
    const r = financialAggregates([tx("m1", "SALE", "SUCCESS", 10_000)], totals(10_000));
    expect(r.financialStatus).toBe("PAID");
  });

  it("a partial manual payment is PARTIALLY_PAID and becomes PAID once the remainder arrives", () => {
    const first = [tx("m1", "SALE", "PENDING", 10_000), tx("m2", "SALE", "SUCCESS", 4_000)];
    expect(financialAggregates(first, totals(10_000)).financialStatus).toBe("PARTIALLY_PAID");
    const second = [...first, tx("m3", "SALE", "SUCCESS", 6_000)];
    const r = financialAggregates(second, totals(10_000));
    expect(r.financialStatus).toBe("PAID");
    expect(r.totalOutstanding).toBe(0);
  });

  it("PAID boundary: received == totalPrice is PAID, one minor unit short is PARTIALLY_PAID", () => {
    expect(financialAggregates([tx("s", "SALE", "SUCCESS", 9_999)], totals(10_000)).financialStatus).toBe("PARTIALLY_PAID");
    expect(financialAggregates([tx("s", "SALE", "SUCCESS", 10_000)], totals(10_000)).financialStatus).toBe("PAID");
    expect(financialAggregates([tx("s", "SALE", "SUCCESS", 9_999)], totals(10_000)).totalOutstanding).toBe(1);
  });

  it("overpayment is PAID and never produces a negative outstanding amount", () => {
    const r = financialAggregates([tx("s", "SALE", "SUCCESS", 12_000)], totals(10_000));
    expect(r.financialStatus).toBe("PAID");
    expect(r.netPayment).toBe(12_000);
    expect(r.totalOutstanding).toBe(0);
  });

  it("ignores FAILURE, ERROR, AWAITING_RESPONSE and UNKNOWN transactions of every kind", () => {
    const noise = (["FAILURE", "ERROR", "AWAITING_RESPONSE", "UNKNOWN"] as const).flatMap((status, i) => [
      tx(`s${i}`, "SALE", status, 10_000),
      tx(`c${i}`, "CAPTURE", status, 10_000),
      tx(`r${i}`, "REFUND", status, 10_000),
      tx(`a${i}`, "AUTHORIZATION", status, 10_000),
    ]);
    expect(financialAggregates(noise, totals(10_000))).toEqual({
      totalReceived: 0,
      totalRefunded: 0,
      totalCapturable: 0,
      netPayment: 0,
      totalOutstanding: 10_000,
      financialStatus: "PENDING",
    });
  });
});

describe("financialAggregates — authorizations", () => {
  it("a successful authorization is AUTHORIZED and fully capturable", () => {
    expect(financialAggregates([tx("a1", "AUTHORIZATION", "SUCCESS", 10_000)], totals(10_000))).toEqual({
      totalReceived: 0,
      totalRefunded: 0,
      totalCapturable: 10_000,
      netPayment: 0,
      totalOutstanding: 10_000,
      financialStatus: "AUTHORIZED",
    });
  });

  it("a full capture of the authorization is PAID and leaves nothing capturable", () => {
    const r = financialAggregates(
      [tx("a1", "AUTHORIZATION", "SUCCESS", 10_000), tx("c1", "CAPTURE", "SUCCESS", 10_000, "a1")],
      totals(10_000),
    );
    expect(r).toMatchObject({ financialStatus: "PAID", totalReceived: 10_000, totalCapturable: 0, totalOutstanding: 0 });
  });

  it("a partial capture is PARTIALLY_PAID and keeps the remainder capturable", () => {
    const r = financialAggregates(
      [tx("a1", "AUTHORIZATION", "SUCCESS", 10_000), tx("c1", "CAPTURE", "SUCCESS", 6_000, "a1")],
      totals(10_000),
    );
    expect(r).toMatchObject({ financialStatus: "PARTIALLY_PAID", totalReceived: 6_000, totalCapturable: 4_000, totalOutstanding: 4_000 });
  });

  it("a final partial capture whose remainder is released with a VOID leaves nothing capturable", () => {
    const r = financialAggregates(
      [
        tx("a1", "AUTHORIZATION", "SUCCESS", 10_000),
        tx("c1", "CAPTURE", "SUCCESS", 6_000, "a1"),
        tx("v1", "VOID", "SUCCESS", 4_000, "a1"),
      ],
      totals(10_000),
    );
    expect(r).toMatchObject({ financialStatus: "PARTIALLY_PAID", totalCapturable: 0, totalOutstanding: 4_000 });
  });

  it("several partial captures add up and reaching totalPrice is PAID", () => {
    const r = financialAggregates(
      [
        tx("a1", "AUTHORIZATION", "SUCCESS", 10_000),
        tx("c1", "CAPTURE", "SUCCESS", 3_333, "a1"),
        tx("c2", "CAPTURE", "SUCCESS", 3_333, "a1"),
        tx("c3", "CAPTURE", "SUCCESS", 3_334, "a1"),
      ],
      totals(10_000),
    );
    expect(r).toMatchObject({ financialStatus: "PAID", totalReceived: 10_000, totalCapturable: 0 });
  });

  it("voiding an authorization is VOIDED with nothing capturable", () => {
    const r = financialAggregates(
      [tx("a1", "AUTHORIZATION", "SUCCESS", 10_000), tx("v1", "VOID", "SUCCESS", 10_000, "a1")],
      totals(10_000),
    );
    expect(r).toMatchObject({ financialStatus: "VOIDED", totalCapturable: 0, totalReceived: 0, totalOutstanding: 10_000 });
  });

  it("a VOID releases the whole remaining authorization regardless of its recorded amount", () => {
    const r = financialAggregates(
      [tx("a1", "AUTHORIZATION", "SUCCESS", 10_000), tx("v1", "VOID", "SUCCESS", 0, "a1")],
      totals(10_000),
    );
    expect(r).toMatchObject({ financialStatus: "VOIDED", totalCapturable: 0 });
  });

  it("pending or failed captures and voids do not reduce the capturable amount", () => {
    const r = financialAggregates(
      [
        tx("a1", "AUTHORIZATION", "SUCCESS", 10_000),
        tx("c1", "CAPTURE", "PENDING", 10_000, "a1"),
        tx("c2", "CAPTURE", "FAILURE", 10_000, "a1"),
        tx("v1", "VOID", "FAILURE", 10_000, "a1"),
        tx("v2", "VOID", "AWAITING_RESPONSE", 10_000, "a1"),
      ],
      totals(10_000),
    );
    expect(r).toMatchObject({ financialStatus: "AUTHORIZED", totalCapturable: 10_000, totalReceived: 0 });
  });

  it("matches children listed before their parent", () => {
    const r = financialAggregates(
      [tx("c1", "CAPTURE", "SUCCESS", 2_500, "a1"), tx("a1", "AUTHORIZATION", "SUCCESS", 10_000)],
      totals(10_000),
    );
    expect(r.totalCapturable).toBe(7_500);
  });

  it("sums capturable amounts across several authorizations", () => {
    const r = financialAggregates(
      [
        tx("a1", "AUTHORIZATION", "SUCCESS", 6_000),
        tx("a2", "AUTHORIZATION", "SUCCESS", 4_000),
        tx("c1", "CAPTURE", "SUCCESS", 1_000, "a1"),
      ],
      totals(10_000),
    );
    expect(r).toMatchObject({ totalCapturable: 9_000, totalReceived: 1_000, financialStatus: "PARTIALLY_PAID" });
  });

  it("an over-captured authorization does not reduce another authorization's capturable amount", () => {
    const r = financialAggregates(
      [
        tx("a1", "AUTHORIZATION", "SUCCESS", 5_000),
        tx("c1", "CAPTURE", "SUCCESS", 7_000, "a1"),
        tx("a2", "AUTHORIZATION", "SUCCESS", 3_000),
      ],
      totals(10_000),
    );
    expect(r.totalCapturable).toBe(3_000);
    expect(r.totalReceived).toBe(7_000);
  });

  it("a failed authorization contributes nothing", () => {
    const r = financialAggregates([tx("a1", "AUTHORIZATION", "FAILURE", 10_000)], totals(10_000));
    expect(r).toMatchObject({ financialStatus: "PENDING", totalCapturable: 0 });
  });

  it("a capture without a parent still counts as received", () => {
    const r = financialAggregates([tx("c1", "CAPTURE", "SUCCESS", 10_000)], totals(10_000));
    expect(r).toMatchObject({ financialStatus: "PAID", totalReceived: 10_000, totalCapturable: 0 });
  });

  it("an authorization with remaining capturable wins over a voided one (AUTHORIZED before VOIDED)", () => {
    const r = financialAggregates(
      [
        tx("a1", "AUTHORIZATION", "SUCCESS", 10_000),
        tx("v1", "VOID", "SUCCESS", 10_000, "a1"),
        tx("a2", "AUTHORIZATION", "SUCCESS", 10_000),
      ],
      totals(10_000),
    );
    expect(r).toMatchObject({ financialStatus: "AUTHORIZED", totalCapturable: 10_000 });
  });

  it("an authorization past authorizationExpiresAt (>= now) is VOIDED and no longer capturable", () => {
    const auth = (expiresAt: Date) => [tx("a1", "AUTHORIZATION", "SUCCESS", 10_000, null, { authorizationExpiresAt: expiresAt })];
    expect(financialAggregates(auth(NOW), totals(10_000), NOW)).toMatchObject({ financialStatus: "VOIDED", totalCapturable: 0 });
    expect(financialAggregates(auth(at(-1)), totals(10_000), NOW)).toMatchObject({ financialStatus: "VOIDED", totalCapturable: 0 });
    expect(financialAggregates(auth(at(1)), totals(10_000), NOW)).toMatchObject({ financialStatus: "AUTHORIZED", totalCapturable: 10_000 });
  });

  it("authorization expiry is ignored when no `now` is passed or no expiry is stored", () => {
    const expired = [tx("a1", "AUTHORIZATION", "SUCCESS", 10_000, null, { authorizationExpiresAt: at(-1) })];
    expect(financialAggregates(expired, totals(10_000)).financialStatus).toBe("AUTHORIZED");
    const noExpiry = [tx("a1", "AUTHORIZATION", "SUCCESS", 10_000, null, { authorizationExpiresAt: null })];
    expect(financialAggregates(noExpiry, totals(10_000), NOW).financialStatus).toBe("AUTHORIZED");
  });
});

describe("financialAggregates — cancellation", () => {
  it("cancelling an unpaid manual order (its pending sale set to FAILURE) is VOIDED", () => {
    const r = financialAggregates([tx("m1", "SALE", "FAILURE", 10_000)], totals(10_000, 10_000, true));
    expect(r.financialStatus).toBe("VOIDED");
  });

  it("a cancelled order with no transactions at all is VOIDED", () => {
    expect(financialAggregates([], totals(10_000, 10_000, true)).financialStatus).toBe("VOIDED");
  });

  it("cancelling a paid order without a refund keeps it PAID", () => {
    const r = financialAggregates([tx("s1", "SALE", "SUCCESS", 10_000)], totals(10_000, 10_000, true));
    expect(r.financialStatus).toBe("PAID");
  });

  it("follows the spec order: an open authorization is AUTHORIZED even on a cancelled order", () => {
    const r = financialAggregates([tx("a1", "AUTHORIZATION", "SUCCESS", 10_000)], totals(10_000, 10_000, true));
    expect(r.financialStatus).toBe("AUTHORIZED");
  });
});

describe("financialAggregates — refunds", () => {
  it("a partial refund is PARTIALLY_REFUNDED; net payment and outstanding follow the current total", () => {
    const r = financialAggregates(
      [tx("s1", "SALE", "SUCCESS", 10_000), tx("r1", "REFUND", "SUCCESS", 3_000, "s1")],
      totals(10_000, 7_000),
    );
    expect(r).toEqual({
      totalReceived: 10_000,
      totalRefunded: 3_000,
      totalCapturable: 0,
      netPayment: 7_000,
      totalOutstanding: 0,
      financialStatus: "PARTIALLY_REFUNDED",
    });
  });

  it("refund boundary: refunded == received is REFUNDED, one minor unit less is PARTIALLY_REFUNDED", () => {
    const sale = tx("s1", "SALE", "SUCCESS", 10_000);
    expect(financialAggregates([sale, tx("r1", "REFUND", "SUCCESS", 9_999, "s1")], totals(10_000, 1)).financialStatus).toBe(
      "PARTIALLY_REFUNDED",
    );
    const full = financialAggregates([sale, tx("r1", "REFUND", "SUCCESS", 10_000, "s1")], totals(10_000, 0));
    expect(full).toMatchObject({ financialStatus: "REFUNDED", netPayment: 0, totalOutstanding: 0 });
  });

  it("several partial refunds reaching the received amount are REFUNDED", () => {
    const r = financialAggregates(
      [
        tx("s1", "SALE", "SUCCESS", 10_000),
        tx("r1", "REFUND", "SUCCESS", 2_500, "s1"),
        tx("r2", "REFUND", "SUCCESS", 7_500, "s1"),
      ],
      totals(10_000, 0),
    );
    expect(r).toMatchObject({ financialStatus: "REFUNDED", totalRefunded: 10_000 });
  });

  it("pending and failed refunds are not counted", () => {
    const r = financialAggregates(
      [
        tx("s1", "SALE", "SUCCESS", 10_000),
        tx("r1", "REFUND", "PENDING", 3_000, "s1"),
        tx("r2", "REFUND", "FAILURE", 3_000, "s1"),
      ],
      totals(10_000, 7_000),
    );
    expect(r).toMatchObject({ financialStatus: "PAID", totalRefunded: 0, netPayment: 10_000, totalOutstanding: 0 });
  });

  it("a refund discrepancy (current total above net payment) shows up as outstanding", () => {
    const r = financialAggregates(
      [tx("s1", "SALE", "SUCCESS", 10_000), tx("r1", "REFUND", "SUCCESS", 3_000, "s1")],
      totals(10_000, 7_500),
    );
    expect(r.totalOutstanding).toBe(500);
  });

  it("refunds on a partially paid order compare against what was received", () => {
    const paid = tx("s1", "SALE", "SUCCESS", 5_000);
    expect(financialAggregates([paid, tx("r1", "REFUND", "SUCCESS", 5_000, "s1")], totals(10_000, 5_000)).financialStatus).toBe(
      "REFUNDED",
    );
    expect(financialAggregates([paid, tx("r1", "REFUND", "SUCCESS", 2_000, "s1")], totals(10_000, 8_000)).financialStatus).toBe(
      "PARTIALLY_REFUNDED",
    );
  });

  it("refunds of a captured authorization work like refunds of a sale", () => {
    const r = financialAggregates(
      [
        tx("a1", "AUTHORIZATION", "SUCCESS", 10_000),
        tx("c1", "CAPTURE", "SUCCESS", 10_000, "a1"),
        tx("r1", "REFUND", "SUCCESS", 10_000, "c1"),
      ],
      totals(10_000, 0),
    );
    expect(r).toMatchObject({ financialStatus: "REFUNDED", totalCapturable: 0, netPayment: 0 });
  });

  it("a refund recorded without any received money is REFUNDED (spec: refunded >= received)", () => {
    const r = financialAggregates([tx("r1", "REFUND", "SUCCESS", 1_000)], totals(10_000));
    expect(r).toMatchObject({ financialStatus: "REFUNDED", netPayment: -1_000, totalOutstanding: 11_000 });
  });
});

describe("financialAggregates — zero totals", () => {
  it("a zero-total order with no transactions is PAID with nothing outstanding", () => {
    expect(financialAggregates([], totals(0))).toMatchObject({ financialStatus: "PAID", totalOutstanding: 0 });
  });

  it("a zero-total order with a zero pending manual sale is PAID", () => {
    expect(financialAggregates([tx("m1", "SALE", "PENDING", 0)], totals(0)).financialStatus).toBe("PAID");
  });

  it("a cancelled zero-total order stays PAID (Shopify keeps a paid order paid on cancel)", () => {
    expect(financialAggregates([], totals(0, 0, true)).financialStatus).toBe("PAID");
  });

  it("zero-amount successful transactions do not count as money moving", () => {
    const r = financialAggregates([tx("s1", "SALE", "SUCCESS", 0)], totals(10_000));
    expect(r).toMatchObject({ financialStatus: "PENDING", totalReceived: 0, totalOutstanding: 10_000 });
  });
});

describe("financialAggregates — validation and large values", () => {
  it.each([10.5, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    "rejects transaction amount %s",
    (amount) => {
      expect(() => financialAggregates([tx("s1", "SALE", "SUCCESS", amount)], totals(10_000))).toThrow(OrderStatusInputError);
    },
  );

  it("rejects invalid amounts even on transactions that are not SUCCESS", () => {
    expect(() => financialAggregates([tx("s1", "SALE", "FAILURE", 1.5)], totals(10_000))).toThrow(OrderStatusInputError);
  });

  it.each([
    { totalPrice: -1, currentTotalPrice: 0, cancelled: false },
    { totalPrice: 0, currentTotalPrice: 0.5, cancelled: false },
    { totalPrice: Number.NaN, currentTotalPrice: 0, cancelled: false },
  ])("rejects invalid totals %o", (t) => {
    expect(() => financialAggregates([], t)).toThrow(OrderStatusInputError);
  });

  it("rejects unknown transaction kinds and statuses", () => {
    const badKind = { ...tx("x", "SALE", "SUCCESS", 1), kind: "CHARGE" } as unknown as PaymentTransactionInput;
    const badStatus = { ...tx("x", "SALE", "SUCCESS", 1), status: "DONE" } as unknown as PaymentTransactionInput;
    expect(() => financialAggregates([badKind], totals(1))).toThrow(OrderStatusInputError);
    expect(() => financialAggregates([badStatus], totals(1))).toThrow(OrderStatusInputError);
  });

  it("rejects an invalid `now` or authorizationExpiresAt date", () => {
    const auth = [tx("a1", "AUTHORIZATION", "SUCCESS", 1, null, { authorizationExpiresAt: new Date("nope") })];
    expect(() => financialAggregates(auth, totals(1), NOW)).toThrow(OrderStatusInputError);
    const ok = [tx("a1", "AUTHORIZATION", "SUCCESS", 1, null, { authorizationExpiresAt: NOW })];
    expect(() => financialAggregates(ok, totals(1), new Date("nope"))).toThrow(OrderStatusInputError);
  });

  it("sums large amounts exactly", () => {
    const big = 2_000_000_000_000;
    const r = financialAggregates(
      [tx("s1", "SALE", "SUCCESS", big), tx("s2", "SALE", "SUCCESS", big), tx("s3", "SALE", "SUCCESS", big)],
      totals(3 * big),
    );
    expect(r).toMatchObject({ totalReceived: 6_000_000_000_000, financialStatus: "PAID", totalOutstanding: 0 });
  });

  it("throws instead of losing precision when a sum exceeds Number.MAX_SAFE_INTEGER", () => {
    const half = Math.floor(Number.MAX_SAFE_INTEGER / 2) + 1;
    expect(() =>
      financialAggregates([tx("s1", "SALE", "SUCCESS", half), tx("s2", "SALE", "SUCCESS", half)], totals(1)),
    ).toThrow(OrderStatusInputError);
  });

  it("does not mutate its inputs", () => {
    const list = Object.freeze([
      Object.freeze(tx("a1", "AUTHORIZATION", "SUCCESS", 10_000)),
      Object.freeze(tx("c1", "CAPTURE", "SUCCESS", 4_000, "a1")),
    ]);
    const t = Object.freeze(totals(10_000));
    expect(() => financialAggregates(list, t, NOW)).not.toThrow();
    expect(list[1].amount).toBe(4_000);
  });

  it("every derived status is one of the enum values", () => {
    const valid: OrderFinancialStatus[] = ["PENDING", "AUTHORIZED", "PARTIALLY_PAID", "PAID", "PARTIALLY_REFUNDED", "REFUNDED", "VOIDED"];
    const r = financialAggregates([tx("s1", "SALE", "SUCCESS", 1)], totals(2));
    expect(valid).toContain(r.financialStatus);
  });
});

// ---------------------------------------------------------------------------
// B.2 order fulfillment status
// ---------------------------------------------------------------------------

function fo(status: FulfillmentOrderStatus, ...remaining: number[]): FulfillmentOrderSnapshot {
  return { status, lineItems: remaining.map((remainingQuantity) => ({ remainingQuantity })) };
}
const lines = (...fulfilled: number[]) => fulfilled.map((fulfilledQuantity) => ({ fulfilledQuantity }));

describe("fulfillmentStatus", () => {
  it("no fulfillment orders and no lines is UNFULFILLED", () => {
    expect(fulfillmentStatus([], [])).toBe("UNFULFILLED");
  });

  it("an OPEN fulfillment order with nothing fulfilled is UNFULFILLED", () => {
    expect(fulfillmentStatus([fo("OPEN", 2, 1)], lines(0, 0))).toBe("UNFULFILLED");
  });

  it("some units fulfilled and some remaining is PARTIALLY_FULFILLED", () => {
    expect(fulfillmentStatus([fo("IN_PROGRESS", 1, 0)], lines(1, 1))).toBe("PARTIALLY_FULFILLED");
  });

  it("everything closed with units fulfilled is FULFILLED", () => {
    expect(fulfillmentStatus([fo("CLOSED", 0), fo("CLOSED", 0)], lines(2, 3))).toBe("FULFILLED");
  });

  it("one closed and one open fulfillment order is PARTIALLY_FULFILLED", () => {
    expect(fulfillmentStatus([fo("CLOSED", 0), fo("OPEN", 3)], lines(2, 0))).toBe("PARTIALLY_FULFILLED");
  });

  it("FULFILLED boundary: an open FO with 0 remaining and fulfilled > 0 is FULFILLED; 1 remaining is not", () => {
    expect(fulfillmentStatus([fo("IN_PROGRESS", 0)], lines(1))).toBe("FULFILLED");
    expect(fulfillmentStatus([fo("IN_PROGRESS", 1)], lines(1))).toBe("PARTIALLY_FULFILLED");
  });

  it("remaining quantity on CLOSED or CANCELLED fulfillment orders is ignored", () => {
    expect(fulfillmentStatus([fo("CLOSED", 0), fo("CANCELLED", 5)], lines(2))).toBe("FULFILLED");
  });

  it("all open fulfillment orders ON_HOLD with nothing fulfilled is ON_HOLD (closed ones ignored)", () => {
    expect(fulfillmentStatus([fo("ON_HOLD", 1), fo("ON_HOLD", 2)], lines(0, 0))).toBe("ON_HOLD");
    expect(fulfillmentStatus([fo("ON_HOLD", 1), fo("CANCELLED", 2)], lines(0, 0))).toBe("ON_HOLD");
  });

  it("all open fulfillment orders SCHEDULED is SCHEDULED", () => {
    expect(fulfillmentStatus([fo("SCHEDULED", 1), fo("SCHEDULED", 1)], lines(0, 0))).toBe("SCHEDULED");
  });

  it("fulfilled units take precedence over holds and schedules", () => {
    expect(fulfillmentStatus([fo("ON_HOLD", 1)], lines(1))).toBe("PARTIALLY_FULFILLED");
    expect(fulfillmentStatus([fo("SCHEDULED", 1)], lines(1))).toBe("PARTIALLY_FULFILLED");
  });

  it("mixed ON_HOLD/SCHEDULED or ON_HOLD/OPEN fulfillment orders are UNFULFILLED", () => {
    expect(fulfillmentStatus([fo("ON_HOLD", 1), fo("SCHEDULED", 1)], lines(0, 0))).toBe("UNFULFILLED");
    expect(fulfillmentStatus([fo("ON_HOLD", 1), fo("OPEN", 1)], lines(0, 0))).toBe("UNFULFILLED");
  });

  it("a cancelled order (all FOs CANCELLED, nothing fulfilled) is UNFULFILLED", () => {
    expect(fulfillmentStatus([fo("CANCELLED", 2), fo("CANCELLED", 1)], lines(0, 0))).toBe("UNFULFILLED");
  });

  it("INCOMPLETE fulfillment orders count as open", () => {
    expect(fulfillmentStatus([fo("INCOMPLETE", 1)], lines(1))).toBe("PARTIALLY_FULFILLED");
    expect(fulfillmentStatus([fo("INCOMPLETE", 1)], lines(0))).toBe("UNFULFILLED");
  });

  it("handles large quantities", () => {
    expect(fulfillmentStatus([fo("CLOSED", 0)], lines(1_000_000_000, 2_000_000_000))).toBe("FULFILLED");
    expect(fulfillmentStatus([fo("IN_PROGRESS", 1_000_000_000)], lines(2_000_000_000))).toBe("PARTIALLY_FULFILLED");
  });

  it.each([-1, 1.5, Number.NaN])("rejects invalid quantity %s", (q) => {
    expect(() => fulfillmentStatus([fo("OPEN", q)], lines(0))).toThrow(OrderStatusInputError);
    expect(() => fulfillmentStatus([fo("OPEN", 1)], lines(q))).toThrow(OrderStatusInputError);
  });

  it("rejects unknown fulfillment order statuses", () => {
    expect(() => fulfillmentStatus([fo("WAITING" as FulfillmentOrderStatus, 1)], lines(0))).toThrow(OrderStatusInputError);
  });

  it("always returns one of the order fulfillment enum values", () => {
    const valid: OrderFulfillmentStatus[] = ["UNFULFILLED", "PARTIALLY_FULFILLED", "FULFILLED", "ON_HOLD", "SCHEDULED"];
    for (const s of ALL_FO_STATUSES) {
      for (const f of [0, 1]) expect(valid).toContain(fulfillmentStatus([fo(s, 1)], lines(f)));
    }
  });
});

describe("isOpenFulfillmentOrderStatus", () => {
  it("everything but CLOSED and CANCELLED is open", () => {
    expect(ALL_FO_STATUSES.filter(isOpenFulfillmentOrderStatus)).toEqual(["OPEN", "IN_PROGRESS", "SCHEDULED", "ON_HOLD", "INCOMPLETE"]);
  });
});

// ---------------------------------------------------------------------------
// Fulfillment-order transitions
// ---------------------------------------------------------------------------

describe("nextFulfillmentOrderStatus — legal transitions", () => {
  it.each<[FulfillmentOrderStatus, FulfillmentOrderEvent, FulfillmentOrderStatus]>([
    ["OPEN", "FULFILL_PARTIAL", "IN_PROGRESS"],
    ["IN_PROGRESS", "FULFILL_PARTIAL", "IN_PROGRESS"],
    ["OPEN", "FULFILL_ALL", "CLOSED"],
    ["IN_PROGRESS", "FULFILL_ALL", "CLOSED"],
    ["OPEN", "HOLD", "ON_HOLD"],
    ["IN_PROGRESS", "HOLD", "ON_HOLD"],
    ["SCHEDULED", "HOLD", "ON_HOLD"],
    ["ON_HOLD", "HOLD", "ON_HOLD"],
    ["INCOMPLETE", "HOLD", "ON_HOLD"],
    ["ON_HOLD", "RELEASE_HOLD", "OPEN"],
    ["SCHEDULED", "SCHEDULE_DUE", "OPEN"],
    ["OPEN", "CANCEL_ORDER", "CANCELLED"],
    ["IN_PROGRESS", "CANCEL_ORDER", "CANCELLED"],
    ["SCHEDULED", "CANCEL_ORDER", "CANCELLED"],
    ["ON_HOLD", "CANCEL_ORDER", "CANCELLED"],
    ["INCOMPLETE", "CANCEL_ORDER", "CANCELLED"],
    ["OPEN", "REMOVE_UNFULFILLED", "CLOSED"],
    ["IN_PROGRESS", "REMOVE_UNFULFILLED", "CLOSED"],
    ["SCHEDULED", "REMOVE_UNFULFILLED", "CLOSED"],
    ["ON_HOLD", "REMOVE_UNFULFILLED", "CLOSED"],
    ["INCOMPLETE", "REMOVE_UNFULFILLED", "CLOSED"],
    ["CLOSED", "CANCEL_FULFILLMENT", "OPEN"],
    ["IN_PROGRESS", "CANCEL_FULFILLMENT", "OPEN"],
    ["ON_HOLD", "CANCEL_FULFILLMENT", "ON_HOLD"],
  ])("%s --%s--> %s", (from, event, to) => {
    expect(nextFulfillmentOrderStatus(from, event)).toBe(to);
  });

  it("cancelling the order leaves CLOSED and CANCELLED fulfillment orders as they are", () => {
    expect(nextFulfillmentOrderStatus("CLOSED", "CANCEL_ORDER")).toBe("CLOSED");
    expect(nextFulfillmentOrderStatus("CANCELLED", "CANCEL_ORDER")).toBe("CANCELLED");
  });
});

describe("nextFulfillmentOrderStatus — RELEASE_HOLD", () => {
  it("stays ON_HOLD while other holds remain", () => {
    expect(nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { activeHoldsAfter: 1 })).toBe("ON_HOLD");
  });

  it("returns to OPEN when the last hold is released", () => {
    expect(nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { activeHoldsAfter: 0 })).toBe("OPEN");
  });

  it("returns to IN_PROGRESS when the fulfillment order already has fulfillments", () => {
    expect(nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { hasFulfillments: true })).toBe("IN_PROGRESS");
  });

  it("returns to SCHEDULED when fulfillAt is still in the future; OPEN once fulfillAt <= now", () => {
    expect(nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { fulfillAt: at(1), now: NOW })).toBe("SCHEDULED");
    expect(nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { fulfillAt: NOW, now: NOW })).toBe("OPEN");
    expect(nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { fulfillAt: at(-1), now: NOW })).toBe("OPEN");
    expect(nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { fulfillAt: null, now: NOW })).toBe("OPEN");
  });

  it("requires `now` when fulfillAt is set", () => {
    expect(() => nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { fulfillAt: at(1) })).toThrow(OrderStatusInputError);
  });

  it.each([-1, 0.5])("rejects activeHoldsAfter %s", (n) => {
    expect(() => nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { activeHoldsAfter: n })).toThrow(OrderStatusInputError);
  });
});

describe("nextFulfillmentOrderStatus — CANCEL_FULFILLMENT", () => {
  it("reopens a CLOSED fulfillment order as IN_PROGRESS when other fulfillments remain", () => {
    expect(nextFulfillmentOrderStatus("CLOSED", "CANCEL_FULFILLMENT", { hasFulfillments: true })).toBe("IN_PROGRESS");
  });

  it("reopens a CLOSED fulfillment order as OPEN when no fulfillment remains", () => {
    expect(nextFulfillmentOrderStatus("CLOSED", "CANCEL_FULFILLMENT", { hasFulfillments: false })).toBe("OPEN");
  });

  it("keeps an IN_PROGRESS order IN_PROGRESS while another fulfillment remains", () => {
    expect(nextFulfillmentOrderStatus("IN_PROGRESS", "CANCEL_FULFILLMENT", { hasFulfillments: true })).toBe("IN_PROGRESS");
  });
});

describe("nextFulfillmentOrderStatus — illegal transitions", () => {
  it.each<[FulfillmentOrderStatus, FulfillmentOrderEvent]>([
    ["CLOSED", "FULFILL_PARTIAL"],
    ["CLOSED", "FULFILL_ALL"],
    ["CANCELLED", "FULFILL_PARTIAL"],
    ["CANCELLED", "FULFILL_ALL"],
    ["ON_HOLD", "FULFILL_PARTIAL"],
    ["ON_HOLD", "FULFILL_ALL"],
    ["SCHEDULED", "FULFILL_PARTIAL"],
    ["SCHEDULED", "FULFILL_ALL"],
    ["INCOMPLETE", "FULFILL_ALL"],
    ["CLOSED", "HOLD"],
    ["CANCELLED", "HOLD"],
    ["OPEN", "RELEASE_HOLD"],
    ["IN_PROGRESS", "RELEASE_HOLD"],
    ["CLOSED", "RELEASE_HOLD"],
    ["OPEN", "SCHEDULE_DUE"],
    ["ON_HOLD", "SCHEDULE_DUE"],
    ["CLOSED", "SCHEDULE_DUE"],
    ["CLOSED", "REMOVE_UNFULFILLED"],
    ["CANCELLED", "REMOVE_UNFULFILLED"],
    ["OPEN", "CANCEL_FULFILLMENT"],
    ["SCHEDULED", "CANCEL_FULFILLMENT"],
    ["INCOMPLETE", "CANCEL_FULFILLMENT"],
    ["CANCELLED", "CANCEL_FULFILLMENT"],
    ["CANCELLED", "RELEASE_HOLD"],
    ["CANCELLED", "SCHEDULE_DUE"],
  ])("%s cannot take %s", (from, event) => {
    expect(() => nextFulfillmentOrderStatus(from, event)).toThrow(IllegalFulfillmentOrderTransitionError);
  });

  it("the error is typed and carries the attempted transition", () => {
    let caught: unknown;
    try {
      nextFulfillmentOrderStatus("CLOSED", "FULFILL_ALL");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(IllegalFulfillmentOrderTransitionError);
    expect(caught).toBeInstanceOf(OrderStatusError);
    const err = caught as IllegalFulfillmentOrderTransitionError;
    expect(err.code).toBe("ILLEGAL_TRANSITION");
    expect(err.from).toBe("CLOSED");
    expect(err.event).toBe("FULFILL_ALL");
    expect(err.message).toMatch(/FULFILL_ALL/);
  });

  it("rejects unknown events and statuses as input errors", () => {
    expect(() => nextFulfillmentOrderStatus("OPEN", "SHIP" as FulfillmentOrderEvent)).toThrow(OrderStatusInputError);
    expect(() => nextFulfillmentOrderStatus("WAITING" as FulfillmentOrderStatus, "CANCEL_ORDER")).toThrow(OrderStatusInputError);
  });

  it("every (status, event) pair returns a valid status or throws an OrderStatusError", () => {
    for (const from of ALL_FO_STATUSES) {
      for (const event of ALL_FO_EVENTS) {
        try {
          expect(ALL_FO_STATUSES).toContain(nextFulfillmentOrderStatus(from, event));
        } catch (e) {
          expect(e).toBeInstanceOf(OrderStatusError);
        }
      }
    }
  });
});

describe("fulfillEventFor", () => {
  it("covering all remaining units is FULFILL_ALL, fewer is FULFILL_PARTIAL", () => {
    expect(fulfillEventFor(3, 3)).toBe("FULFILL_ALL");
    expect(fulfillEventFor(3, 2)).toBe("FULFILL_PARTIAL");
    expect(fulfillEventFor(3, 1)).toBe("FULFILL_PARTIAL");
    expect(fulfillEventFor(1_000_000, 999_999)).toBe("FULFILL_PARTIAL");
  });

  it.each<[number, number]>([
    [3, 0],
    [3, 4],
    [0, 0],
    [3, -1],
    [3, 1.5],
    [-1, 1],
  ])("rejects remaining=%s quantity=%s", (remaining, quantity) => {
    expect(() => fulfillEventFor(remaining, quantity)).toThrow(OrderStatusInputError);
  });
});

describe("initialFulfillmentOrderStatus", () => {
  it("defaults to OPEN", () => {
    expect(initialFulfillmentOrderStatus()).toBe("OPEN");
    expect(initialFulfillmentOrderStatus({ fulfillAt: null, now: NOW })).toBe("OPEN");
  });

  it("is SCHEDULED when fulfillAt is in the future, OPEN when it is now or past", () => {
    expect(initialFulfillmentOrderStatus({ fulfillAt: at(1), now: NOW })).toBe("SCHEDULED");
    expect(initialFulfillmentOrderStatus({ fulfillAt: NOW, now: NOW })).toBe("OPEN");
    expect(initialFulfillmentOrderStatus({ fulfillAt: at(-1), now: NOW })).toBe("OPEN");
  });

  it("a hold (awaiting payment / out of stock) wins over a schedule", () => {
    expect(initialFulfillmentOrderStatus({ onHold: true })).toBe("ON_HOLD");
    expect(initialFulfillmentOrderStatus({ onHold: true, fulfillAt: at(1), now: NOW })).toBe("ON_HOLD");
  });

  it("requires `now` when fulfillAt is set", () => {
    expect(() => initialFulfillmentOrderStatus({ fulfillAt: at(1) })).toThrow(OrderStatusInputError);
  });
});

// ---------------------------------------------------------------------------
// Closing
// ---------------------------------------------------------------------------

const qty = (...current: number[]) => current.map((currentQuantity) => ({ currentQuantity }));

describe("orderShouldClose / orderCloseReason", () => {
  it("closes a FULFILLED order with nothing outstanding", () => {
    const input = { fulfillmentStatus: "FULFILLED" as const, totalOutstanding: 0, lineItems: qty(1, 2) };
    expect(orderShouldClose(input)).toBe(true);
    expect(orderCloseReason(input)).toBe("FULFILLED_AND_PAID");
  });

  it("keeps a FULFILLED order open while one minor unit is outstanding", () => {
    const input = { fulfillmentStatus: "FULFILLED" as const, totalOutstanding: 1, lineItems: qty(1) };
    expect(orderShouldClose(input)).toBe(false);
    expect(orderCloseReason(input)).toBeNull();
  });

  it.each<OrderFulfillmentStatus>(["UNFULFILLED", "PARTIALLY_FULFILLED", "ON_HOLD", "SCHEDULED"])(
    "keeps a %s order open even when nothing is outstanding",
    (fulfillmentStatus) => {
      expect(orderShouldClose({ fulfillmentStatus, totalOutstanding: 0, lineItems: qty(1) })).toBe(false);
    },
  );

  it("closes when every line was refunded or cancelled, regardless of payment or fulfillment", () => {
    const input = { fulfillmentStatus: "UNFULFILLED" as const, totalOutstanding: 1_000, lineItems: qty(0, 0) };
    expect(orderShouldClose(input)).toBe(true);
    expect(orderCloseReason(input)).toBe("ALL_LINES_REMOVED");
  });

  it("stays open while any line has a current quantity", () => {
    expect(orderShouldClose({ fulfillmentStatus: "UNFULFILLED", totalOutstanding: 0, lineItems: qty(0, 1) })).toBe(false);
  });

  it("an order without line items is not closed by the every-line rule", () => {
    expect(orderShouldClose({ fulfillmentStatus: "UNFULFILLED", totalOutstanding: 0, lineItems: [] })).toBe(false);
  });

  it("a cancelled order always closes", () => {
    const input = { fulfillmentStatus: "UNFULFILLED" as const, totalOutstanding: 5_000, lineItems: qty(2), cancelled: true };
    expect(orderShouldClose(input)).toBe(true);
    expect(orderCloseReason(input)).toBe("CANCELLED");
  });

  it("rejects invalid outstanding amounts and quantities", () => {
    expect(() => orderShouldClose({ fulfillmentStatus: "FULFILLED", totalOutstanding: -1, lineItems: qty(1) })).toThrow(
      OrderStatusInputError,
    );
    expect(() => orderShouldClose({ fulfillmentStatus: "FULFILLED", totalOutstanding: 0, lineItems: qty(0.5) })).toThrow(
      OrderStatusInputError,
    );
  });

  it("works end to end with the other derivations", () => {
    const money = financialAggregates([tx("s1", "SALE", "SUCCESS", 10_000)], totals(10_000));
    const status = fulfillmentStatus([fo("CLOSED", 0)], lines(2));
    expect(orderShouldClose({ fulfillmentStatus: status, totalOutstanding: money.totalOutstanding, lineItems: qty(2) })).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

describe("status labels", () => {
  it("maps every financial status to the admin badge text", () => {
    expect(FINANCIAL_STATUS_LABELS).toEqual({
      PENDING: "Payment pending",
      AUTHORIZED: "Authorized",
      PARTIALLY_PAID: "Partially paid",
      PAID: "Paid",
      PARTIALLY_REFUNDED: "Partially refunded",
      REFUNDED: "Refunded",
      VOIDED: "Voided",
    });
    expect(financialStatusLabel("PAID")).toBe("Paid");
    expect(financialStatusLabel("PARTIALLY_REFUNDED")).toBe("Partially refunded");
  });

  it("maps every fulfillment status to the admin badge text", () => {
    expect(FULFILLMENT_STATUS_LABELS).toEqual({
      UNFULFILLED: "Unfulfilled",
      PARTIALLY_FULFILLED: "Partially fulfilled",
      FULFILLED: "Fulfilled",
      ON_HOLD: "On hold",
      SCHEDULED: "Scheduled",
    });
    expect(fulfillmentStatusLabel("ON_HOLD")).toBe("On hold");
  });

  it("falls back to a humanized label for values it does not know", () => {
    expect(financialStatusLabel("EXPIRED" as OrderFinancialStatus)).toBe("Expired");
    expect(fulfillmentStatusLabel("IN_TRANSIT" as OrderFulfillmentStatus)).toBe("In transit");
  });

  it("label maps are frozen", () => {
    expect(Object.isFrozen(FINANCIAL_STATUS_LABELS)).toBe(true);
    expect(Object.isFrozen(FULFILLMENT_STATUS_LABELS)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Adversarial review — scenarios the first suite did not cover
// ---------------------------------------------------------------------------

describe("review: a reopened fulfillment order keeps its unreleased holds", () => {
  // Path: a partly fulfilled FO is held, its last unfulfilled unit is refunded with restock CANCEL (REMOVE_UNFULFILLED
  // closes it while the hold row stays), then one of its fulfillments is cancelled and the units come back.
  it("CANCEL_FULFILLMENT on a CLOSED FO that still carries a hold reopens it ON_HOLD, not OPEN/IN_PROGRESS", () => {
    expect(nextFulfillmentOrderStatus("CLOSED", "CANCEL_FULFILLMENT", { activeHoldsAfter: 1 })).toBe("ON_HOLD");
    expect(nextFulfillmentOrderStatus("CLOSED", "CANCEL_FULFILLMENT", { activeHoldsAfter: 2, hasFulfillments: true })).toBe("ON_HOLD");
    expect(nextFulfillmentOrderStatus("IN_PROGRESS", "CANCEL_FULFILLMENT", { activeHoldsAfter: 1, hasFulfillments: true })).toBe("ON_HOLD");
  });

  it("with no hold left the reopen rules are unchanged (boundary activeHoldsAfter = 0)", () => {
    expect(nextFulfillmentOrderStatus("CLOSED", "CANCEL_FULFILLMENT", { activeHoldsAfter: 0 })).toBe("OPEN");
    expect(nextFulfillmentOrderStatus("CLOSED", "CANCEL_FULFILLMENT", { activeHoldsAfter: 0, hasFulfillments: true })).toBe("IN_PROGRESS");
  });

  it("end to end: the held FO cannot be fulfilled after the fulfillment is cancelled, only after the hold is released", () => {
    let status: FulfillmentOrderStatus = "OPEN";
    status = nextFulfillmentOrderStatus(status, fulfillEventFor(3, 2)); // 2 of 3 shipped
    expect(status).toBe("IN_PROGRESS");
    status = nextFulfillmentOrderStatus(status, "HOLD"); // fraud hold
    status = nextFulfillmentOrderStatus(status, "REMOVE_UNFULFILLED"); // last unit refunded, restock CANCEL
    expect(status).toBe("CLOSED");
    status = nextFulfillmentOrderStatus(status, "CANCEL_FULFILLMENT", { activeHoldsAfter: 1, hasFulfillments: false });
    expect(status).toBe("ON_HOLD");
    expect(() => nextFulfillmentOrderStatus(status, "FULFILL_ALL")).toThrow(IllegalFulfillmentOrderTransitionError);
    status = nextFulfillmentOrderStatus(status, "RELEASE_HOLD", { activeHoldsAfter: 0, hasFulfillments: false });
    expect(status).toBe("OPEN");
    expect(nextFulfillmentOrderStatus(status, fulfillEventFor(2, 2))).toBe("CLOSED");
  });

  it.each([-1, 0.5, Number.NaN])("rejects activeHoldsAfter %s on CANCEL_FULFILLMENT", (n) => {
    expect(() => nextFulfillmentOrderStatus("CLOSED", "CANCEL_FULFILLMENT", { activeHoldsAfter: n })).toThrow(OrderStatusInputError);
    expect(() => nextFulfillmentOrderStatus("ON_HOLD", "CANCEL_FULFILLMENT", { activeHoldsAfter: n })).toThrow(OrderStatusInputError);
  });

  it("an illegal CANCEL_FULFILLMENT is reported as an illegal transition even with a bad hold count", () => {
    expect(() => nextFulfillmentOrderStatus("OPEN", "CANCEL_FULFILLMENT", { activeHoldsAfter: -1 })).toThrow(
      IllegalFulfillmentOrderTransitionError,
    );
  });

  it("an ON_HOLD FO stays ON_HOLD when one of its fulfillments is cancelled, whatever hasFulfillments says", () => {
    expect(nextFulfillmentOrderStatus("ON_HOLD", "CANCEL_FULFILLMENT", { hasFulfillments: true, activeHoldsAfter: 1 })).toBe("ON_HOLD");
    expect(nextFulfillmentOrderStatus("ON_HOLD", "CANCEL_FULFILLMENT", { hasFulfillments: false, activeHoldsAfter: 1 })).toBe("ON_HOLD");
  });
});

const DAY = 24 * 60 * 60 * 1000;

/** Every ordering of `items` (small inputs only). */
function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [items.slice()];
  return items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
}

describe("review: financial lifecycles and invariants", () => {
  const auth = tx("a1", "AUTHORIZATION", "SUCCESS", 10_000, null, { authorizationExpiresAt: at(7 * DAY) });

  it("a manual-capture order walks AUTHORIZED → PAID → PARTIALLY_REFUNDED → REFUNDED", () => {
    const capture = tx("c1", "CAPTURE", "SUCCESS", 10_000, "a1");
    const refund1 = tx("r1", "REFUND", "SUCCESS", 2_500, "c1");
    const refund2 = tx("r2", "REFUND", "SUCCESS", 7_500, "c1");
    expect(financialAggregates([auth], totals(10_000), NOW)).toMatchObject({
      financialStatus: "AUTHORIZED",
      totalCapturable: 10_000,
      totalOutstanding: 10_000,
    });
    expect(financialAggregates([auth, capture], totals(10_000), NOW)).toMatchObject({
      financialStatus: "PAID",
      totalCapturable: 0,
      totalOutstanding: 0,
    });
    expect(financialAggregates([auth, capture, refund1], totals(10_000, 7_500), NOW)).toMatchObject({
      financialStatus: "PARTIALLY_REFUNDED",
      netPayment: 7_500,
      totalOutstanding: 0,
    });
    expect(financialAggregates([auth, capture, refund1, refund2], totals(10_000, 0), NOW)).toMatchObject({
      financialStatus: "REFUNDED",
      netPayment: 0,
      totalOutstanding: 0,
    });
  });

  it("authorization expiry never takes back money that was already captured", () => {
    const rows = [auth, tx("c1", "CAPTURE", "SUCCESS", 10_000, "a1")];
    expect(financialAggregates(rows, totals(10_000), at(8 * DAY))).toMatchObject({ financialStatus: "PAID", totalCapturable: 0 });
  });

  it("an authorization that expires after a partial capture is PARTIALLY_PAID with nothing left to capture", () => {
    const rows = [auth, tx("c1", "CAPTURE", "SUCCESS", 6_000, "a1")];
    expect(financialAggregates(rows, totals(10_000), at(7 * DAY - 1))).toMatchObject({ financialStatus: "PARTIALLY_PAID", totalCapturable: 4_000 });
    expect(financialAggregates(rows, totals(10_000), at(7 * DAY))).toMatchObject({
      financialStatus: "PARTIALLY_PAID",
      totalCapturable: 0,
      totalOutstanding: 4_000,
    });
  });

  it("a second payment after a final partial capture makes the order PAID", () => {
    const rows = [
      auth,
      tx("c1", "CAPTURE", "SUCCESS", 6_000, "a1"),
      tx("v1", "VOID", "SUCCESS", 4_000, "a1"),
      tx("s2", "SALE", "SUCCESS", 4_000),
    ];
    expect(financialAggregates(rows, totals(10_000), NOW)).toMatchObject({ financialStatus: "PAID", totalCapturable: 0, totalOutstanding: 0 });
  });

  it("with one expired and one live authorization only the live one is capturable", () => {
    const rows = [
      tx("a1", "AUTHORIZATION", "SUCCESS", 6_000, null, { authorizationExpiresAt: at(-1) }),
      tx("a2", "AUTHORIZATION", "SUCCESS", 4_000, null, { authorizationExpiresAt: at(DAY) }),
    ];
    expect(financialAggregates(rows, totals(10_000), NOW)).toMatchObject({ financialStatus: "AUTHORIZED", totalCapturable: 4_000 });
  });

  it("a gift card plus a card authorization is PARTIALLY_PAID with the card amount still capturable", () => {
    const rows = [tx("g1", "SALE", "SUCCESS", 3_000), tx("a1", "AUTHORIZATION", "SUCCESS", 7_000)];
    expect(financialAggregates(rows, totals(10_000), NOW)).toEqual({
      totalReceived: 3_000,
      totalRefunded: 0,
      totalCapturable: 7_000,
      netPayment: 3_000,
      totalOutstanding: 7_000,
      financialStatus: "PARTIALLY_PAID",
    });
  });

  it("refund.failed (the same refund row turning SUCCESS → FAILURE) puts the order back to PAID", () => {
    const sale = tx("s1", "SALE", "SUCCESS", 10_000);
    expect(financialAggregates([sale, tx("r1", "REFUND", "SUCCESS", 4_000, "s1")], totals(10_000, 6_000)).financialStatus).toBe(
      "PARTIALLY_REFUNDED",
    );
    const failed = financialAggregates([sale, tx("r1", "REFUND", "FAILURE", 4_000, "s1")], totals(10_000, 6_000));
    expect(failed).toMatchObject({ financialStatus: "PAID", totalRefunded: 0, netPayment: 10_000 });
  });

  it("VOIDED and REFUNDED (terminal in the spec table) survive a later cancel and non-SUCCESS rows", () => {
    const voided = [tx("a1", "AUTHORIZATION", "SUCCESS", 10_000), tx("v1", "VOID", "SUCCESS", 10_000, "a1")];
    const noise = [tx("c9", "CAPTURE", "FAILURE", 10_000, "a1"), tx("s9", "SALE", "PENDING", 10_000)];
    expect(financialAggregates([...voided, ...noise], totals(10_000, 10_000, true)).financialStatus).toBe("VOIDED");
    const refunded = [tx("s1", "SALE", "SUCCESS", 10_000), tx("r1", "REFUND", "SUCCESS", 10_000, "s1")];
    expect(financialAggregates([...refunded, tx("r9", "REFUND", "PENDING", 500, "s1")], totals(10_000, 0, true)).financialStatus).toBe(
      "REFUNDED",
    );
  });

  it("a cancelled, voided, unpaid order keeps currentTotalPrice as outstanding (spec formula; the cancel flow owns currentTotalPrice)", () => {
    const rows = [tx("a1", "AUTHORIZATION", "SUCCESS", 10_000), tx("v1", "VOID", "SUCCESS", 10_000, "a1")];
    expect(financialAggregates(rows, totals(10_000, 10_000, true))).toMatchObject({ financialStatus: "VOIDED", totalOutstanding: 10_000 });
    expect(financialAggregates(rows, totals(10_000, 0, true))).toMatchObject({ financialStatus: "VOIDED", totalOutstanding: 0 });
  });

  it("the result does not depend on the order the transaction rows arrive in", () => {
    const rows = [
      tx("a1", "AUTHORIZATION", "SUCCESS", 10_000, null, { authorizationExpiresAt: at(DAY) }),
      tx("c1", "CAPTURE", "SUCCESS", 6_000, "a1"),
      tx("v1", "VOID", "SUCCESS", 4_000, "a1"),
      tx("r1", "REFUND", "SUCCESS", 1_000, "c1"),
      tx("a2", "AUTHORIZATION", "SUCCESS", 500),
    ];
    const expected = financialAggregates(rows, totals(10_500, 9_500), NOW);
    expect(expected).toEqual({
      totalReceived: 6_000,
      totalRefunded: 1_000,
      totalCapturable: 500,
      netPayment: 5_000,
      totalOutstanding: 4_500,
      financialStatus: "PARTIALLY_REFUNDED",
    });
    for (const order of permutations(rows)) expect(financialAggregates(order, totals(10_500, 9_500), NOW)).toEqual(expected);
  });

  it("10,000 one-unit captures sum exactly and hit the PAID boundary on the last one", () => {
    const captures = Array.from({ length: 10_000 }, (_, i) => tx(`c${i}`, "CAPTURE", "SUCCESS", 1, "a1"));
    const authRow = tx("a1", "AUTHORIZATION", "SUCCESS", 10_000);
    expect(financialAggregates([authRow, ...captures.slice(0, 9_999)], totals(10_000))).toMatchObject({
      financialStatus: "PARTIALLY_PAID",
      totalReceived: 9_999,
      totalCapturable: 1,
      totalOutstanding: 1,
    });
    expect(financialAggregates([authRow, ...captures], totals(10_000))).toMatchObject({
      financialStatus: "PAID",
      totalReceived: 10_000,
      totalCapturable: 0,
      totalOutstanding: 0,
    });
  });

  it("amounts up to Number.MAX_SAFE_INTEGER are handled exactly", () => {
    const max = Number.MAX_SAFE_INTEGER;
    const rows = [tx("a1", "AUTHORIZATION", "SUCCESS", max), tx("c1", "CAPTURE", "SUCCESS", max - 1, "a1")];
    expect(financialAggregates(rows, totals(max))).toMatchObject({
      financialStatus: "PARTIALLY_PAID",
      totalCapturable: 1,
      totalOutstanding: 1,
    });
  });
});

describe("review: fulfillment status over whole flows", () => {
  it("successive partial fulfillments stay IN_PROGRESS and close exactly on the last unit", () => {
    let status: FulfillmentOrderStatus = "OPEN";
    let remaining = 5;
    let fulfilled = 0;
    const seen: [FulfillmentOrderStatus, OrderFulfillmentStatus][] = [];
    for (const q of [2, 2, 1]) {
      status = nextFulfillmentOrderStatus(status, fulfillEventFor(remaining, q));
      remaining -= q;
      fulfilled += q;
      seen.push([status, fulfillmentStatus([fo(status, remaining)], lines(fulfilled))]);
    }
    expect(seen).toEqual([
      ["IN_PROGRESS", "PARTIALLY_FULFILLED"],
      ["IN_PROGRESS", "PARTIALLY_FULFILLED"],
      ["CLOSED", "FULFILLED"],
    ]);
  });

  it("a partly fulfilled order whose other units are refunded with restock CANCEL becomes FULFILLED and closes", () => {
    let status = nextFulfillmentOrderStatus("OPEN", fulfillEventFor(3, 2));
    status = nextFulfillmentOrderStatus(status, "REMOVE_UNFULFILLED");
    expect(status).toBe("CLOSED");
    const orderStatus = fulfillmentStatus([fo(status, 0)], lines(2));
    expect(orderStatus).toBe("FULFILLED");
    const money = financialAggregates(
      [tx("s1", "SALE", "SUCCESS", 3_000), tx("r1", "REFUND", "SUCCESS", 1_000, "s1")],
      totals(3_000, 2_000),
    );
    expect(orderCloseReason({ fulfillmentStatus: orderStatus, totalOutstanding: money.totalOutstanding, lineItems: qty(2) })).toBe(
      "FULFILLED_AND_PAID",
    );
  });

  it("cancelling a partly fulfilled order reports FULFILLED (spec ladder: remaining counts open FOs only)", () => {
    const status = nextFulfillmentOrderStatus("IN_PROGRESS", "CANCEL_ORDER");
    expect(status).toBe("CANCELLED");
    expect(fulfillmentStatus([fo(status, 1)], lines(2))).toBe("FULFILLED");
  });

  it("FOs closed by removal do not stop the remaining FOs from reporting ON_HOLD or SCHEDULED", () => {
    expect(fulfillmentStatus([fo("CLOSED", 0), fo("CANCELLED", 2), fo("ON_HOLD", 1)], lines(0, 0, 0))).toBe("ON_HOLD");
    expect(fulfillmentStatus([fo("CLOSED", 0), fo("SCHEDULED", 1), fo("SCHEDULED", 4)], lines(0, 0))).toBe("SCHEDULED");
  });

  it("a scheduled FO that is put on hold: the due job cannot open it; release goes back to SCHEDULED or OPEN", () => {
    const fulfillAt = at(DAY);
    const held = nextFulfillmentOrderStatus(initialFulfillmentOrderStatus({ fulfillAt, now: NOW }), "HOLD");
    expect(held).toBe("ON_HOLD");
    expect(() => nextFulfillmentOrderStatus(held, "SCHEDULE_DUE")).toThrow(IllegalFulfillmentOrderTransitionError);
    expect(nextFulfillmentOrderStatus(held, "RELEASE_HOLD", { fulfillAt, now: at(DAY - 1) })).toBe("SCHEDULED");
    expect(nextFulfillmentOrderStatus(held, "RELEASE_HOLD", { fulfillAt, now: at(DAY) })).toBe("OPEN");
  });

  it("an FO with no line items counts as open but adds nothing to the remaining quantity", () => {
    expect(fulfillmentStatus([fo("OPEN")], lines(0))).toBe("UNFULFILLED");
    expect(fulfillmentStatus([fo("OPEN"), fo("CLOSED", 0)], lines(1))).toBe("FULFILLED");
  });

  it("cancelling a fulfillment on an already-cancelled order: re-applying CANCEL_ORDER keeps the FO from reopening", () => {
    const reopened = nextFulfillmentOrderStatus("CLOSED", "CANCEL_FULFILLMENT", { hasFulfillments: false });
    expect(reopened).toBe("OPEN");
    expect(nextFulfillmentOrderStatus(reopened, "CANCEL_ORDER")).toBe("CANCELLED");
  });

  it("fulfillEventFor works up to Number.MAX_SAFE_INTEGER and rejects anything larger", () => {
    const max = Number.MAX_SAFE_INTEGER;
    expect(fulfillEventFor(max, max)).toBe("FULFILL_ALL");
    expect(fulfillEventFor(max, max - 1)).toBe("FULFILL_PARTIAL");
    expect(() => fulfillEventFor(max + 1, 1)).toThrow(OrderStatusInputError);
  });
});

describe("review: closing with real aggregates", () => {
  it("a FULFILLED order that is only AUTHORIZED stays open until the money is captured", () => {
    const authOnly = financialAggregates([tx("a1", "AUTHORIZATION", "SUCCESS", 10_000)], totals(10_000));
    expect(orderShouldClose({ fulfillmentStatus: "FULFILLED", totalOutstanding: authOnly.totalOutstanding, lineItems: qty(1) })).toBe(false);
    const captured = financialAggregates(
      [tx("a1", "AUTHORIZATION", "SUCCESS", 10_000), tx("c1", "CAPTURE", "SUCCESS", 10_000, "a1")],
      totals(10_000),
    );
    expect(orderShouldClose({ fulfillmentStatus: "FULFILLED", totalOutstanding: captured.totalOutstanding, lineItems: qty(1) })).toBe(true);
  });

  it("a zero-total order closes as soon as it is fulfilled", () => {
    const money = financialAggregates([tx("m1", "SALE", "PENDING", 0)], totals(0));
    expect(orderCloseReason({ fulfillmentStatus: "FULFILLED", totalOutstanding: money.totalOutstanding, lineItems: qty(1) })).toBe(
      "FULFILLED_AND_PAID",
    );
  });

  it("CANCELLED wins over the other reasons; ALL_LINES_REMOVED wins over FULFILLED_AND_PAID", () => {
    expect(orderCloseReason({ fulfillmentStatus: "FULFILLED", totalOutstanding: 0, lineItems: qty(0), cancelled: true })).toBe("CANCELLED");
    expect(orderCloseReason({ fulfillmentStatus: "FULFILLED", totalOutstanding: 0, lineItems: qty(0, 0) })).toBe("ALL_LINES_REMOVED");
  });
});

// ---------------------------------------------------------------------------
// Adversarial review 2 — bugs proven by failing tests, then fixed
// ---------------------------------------------------------------------------

describe("review 2: a transaction row passed twice is rejected instead of double-counted", () => {
  // Realistic caller slip: `financialAggregates([...order.transactions, created], …)` after re-reading the rows that
  // already include `created`. Before the fix the order below showed PAID with nothing outstanding while only 5,000
  // of 10,000 had been received.
  it("the same SUCCESS sale twice throws", () => {
    const sale = tx("s1", "SALE", "SUCCESS", 5_000);
    expect(() => financialAggregates([sale, sale], totals(10_000))).toThrow(OrderStatusInputError);
  });

  it("two rows sharing an id throw even when their statuses differ", () => {
    const pending = tx("r1", "REFUND", "PENDING", 3_000, "s1");
    const succeeded = tx("r1", "REFUND", "SUCCESS", 3_000, "s1");
    expect(() => financialAggregates([tx("s1", "SALE", "SUCCESS", 10_000), pending, succeeded], totals(10_000, 7_000))).toThrow(
      OrderStatusInputError,
    );
  });

  it("distinct ids are still accepted (boundary)", () => {
    const rows = [tx("s1", "SALE", "SUCCESS", 5_000), tx("s2", "SALE", "SUCCESS", 5_000)];
    expect(financialAggregates(rows, totals(10_000))).toMatchObject({ financialStatus: "PAID", totalReceived: 10_000 });
  });
});

describe("review 2: fulfillment orders of a cancelled order are frozen (orderCancelled)", () => {
  // Before the fix: an FO that was CLOSED (fully shipped) when the order was cancelled reopened as OPEN/IN_PROGRESS on
  // CANCEL_FULFILLMENT — the order then showed Unfulfilled and stock was re-committed for an order that will never ship.
  it("CANCEL_FULFILLMENT on a CLOSED FO of a cancelled order is rejected instead of reopening it", () => {
    expect(() => nextFulfillmentOrderStatus("CLOSED", "CANCEL_FULFILLMENT", { orderCancelled: true })).toThrow(
      IllegalFulfillmentOrderTransitionError,
    );
    expect(() =>
      nextFulfillmentOrderStatus("CLOSED", "CANCEL_FULFILLMENT", { orderCancelled: true, hasFulfillments: true }),
    ).toThrow(IllegalFulfillmentOrderTransitionError);
  });

  it("the error says why", () => {
    let caught: unknown;
    try {
      nextFulfillmentOrderStatus("CLOSED", "CANCEL_FULFILLMENT", { orderCancelled: true });
    } catch (e) {
      caught = e;
    }
    const err = caught as IllegalFulfillmentOrderTransitionError;
    expect(err).toBeInstanceOf(IllegalFulfillmentOrderTransitionError);
    expect(err.from).toBe("CLOSED");
    expect(err.event).toBe("CANCEL_FULFILLMENT");
    expect(err.message).toMatch(/cancelled order/);
  });

  it("every event except CANCEL_ORDER is rejected on any FO of a cancelled order", () => {
    for (const from of ALL_FO_STATUSES) {
      for (const event of ALL_FO_EVENTS.filter((e) => e !== "CANCEL_ORDER")) {
        expect(() => nextFulfillmentOrderStatus(from, event, { orderCancelled: true })).toThrow(IllegalFulfillmentOrderTransitionError);
      }
    }
  });

  it("CANCEL_ORDER stays idempotent: open FOs become CANCELLED, CLOSED/CANCELLED stay", () => {
    for (const from of ALL_FO_STATUSES) {
      const once = nextFulfillmentOrderStatus(from, "CANCEL_ORDER", { orderCancelled: true });
      expect(once).toBe(isOpenFulfillmentOrderStatus(from) ? "CANCELLED" : from);
      expect(nextFulfillmentOrderStatus(once, "CANCEL_ORDER", { orderCancelled: true })).toBe(once);
    }
  });

  it("orderCancelled: false keeps every existing transition (boundary)", () => {
    expect(nextFulfillmentOrderStatus("CLOSED", "CANCEL_FULFILLMENT", { orderCancelled: false })).toBe("OPEN");
    expect(nextFulfillmentOrderStatus("OPEN", "FULFILL_PARTIAL", { orderCancelled: false })).toBe("IN_PROGRESS");
  });
});

describe("review 2: invalid dates are rejected on every path, not only when they decide the result", () => {
  const bad = new Date("not a date");

  it("initialFulfillmentOrderStatus rejects an invalid fulfillAt even when a hold wins", () => {
    // Before the fix this returned ON_HOLD; the later RELEASE_HOLD then failed on the same date and the FO stayed held.
    expect(() => initialFulfillmentOrderStatus({ onHold: true, fulfillAt: bad, now: NOW })).toThrow(OrderStatusInputError);
  });

  it("initialFulfillmentOrderStatus rejects an invalid now", () => {
    expect(() => initialFulfillmentOrderStatus({ now: bad })).toThrow(OrderStatusInputError);
  });

  it("RELEASE_HOLD rejects an invalid fulfillAt while other holds remain or fulfillments exist", () => {
    expect(() => nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { activeHoldsAfter: 1, fulfillAt: bad })).toThrow(
      OrderStatusInputError,
    );
    expect(() => nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { hasFulfillments: true, fulfillAt: bad, now: NOW })).toThrow(
      OrderStatusInputError,
    );
  });

  it("valid dates on those paths still work, and `now` is only demanded when fulfillAt decides the result", () => {
    expect(initialFulfillmentOrderStatus({ onHold: true, fulfillAt: at(1) })).toBe("ON_HOLD");
    expect(nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { activeHoldsAfter: 1, fulfillAt: at(1) })).toBe("ON_HOLD");
    expect(nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { hasFulfillments: true, fulfillAt: at(1) })).toBe("IN_PROGRESS");
  });

  it("financialAggregates rejects an invalid authorizationExpiresAt even without `now`", () => {
    // Before the fix the same row threw with `now` and was silently accepted without it.
    const rows = [tx("a1", "AUTHORIZATION", "SUCCESS", 10_000, null, { authorizationExpiresAt: bad })];
    expect(() => financialAggregates(rows, totals(10_000))).toThrow(OrderStatusInputError);
  });
});

describe("review 2: orderCloseReason validates the fulfillment status", () => {
  it("an unknown fulfillmentStatus throws instead of silently never closing", () => {
    const input = { fulfillmentStatus: "fulfilled" as OrderFulfillmentStatus, totalOutstanding: 0, lineItems: qty(1) };
    expect(() => orderCloseReason(input)).toThrow(OrderStatusInputError);
    expect(() => orderShouldClose(input)).toThrow(OrderStatusInputError);
  });
});

/** Deterministic pseudo-random integers in [0, n) (tests only; the engine never uses randomness). */
function seeded(seed: number): (n: number) => number {
  let state = seed >>> 0;
  return (n: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state % n;
  };
}

describe("review 2: extra coverage (scenarios the earlier suites did not exercise)", () => {
  it("stacked holds are released one at a time and only the last one reopens the FO", () => {
    let status: FulfillmentOrderStatus = "OPEN";
    status = nextFulfillmentOrderStatus(status, "HOLD"); // fraud
    status = nextFulfillmentOrderStatus(status, "HOLD"); // address
    status = nextFulfillmentOrderStatus(status, "HOLD"); // awaiting payment
    expect(status).toBe("ON_HOLD");
    status = nextFulfillmentOrderStatus(status, "RELEASE_HOLD", { activeHoldsAfter: 2 });
    status = nextFulfillmentOrderStatus(status, "RELEASE_HOLD", { activeHoldsAfter: 1 });
    expect(status).toBe("ON_HOLD");
    expect(nextFulfillmentOrderStatus(status, "RELEASE_HOLD", { activeHoldsAfter: 0 })).toBe("OPEN");
  });

  it("cancelling two fulfillments of a CLOSED FO one after the other goes IN_PROGRESS then OPEN", () => {
    let status: FulfillmentOrderStatus = "OPEN";
    status = nextFulfillmentOrderStatus(status, fulfillEventFor(4, 1));
    status = nextFulfillmentOrderStatus(status, fulfillEventFor(3, 3));
    expect(status).toBe("CLOSED");
    status = nextFulfillmentOrderStatus(status, "CANCEL_FULFILLMENT", { hasFulfillments: true });
    expect(status).toBe("IN_PROGRESS");
    status = nextFulfillmentOrderStatus(status, "CANCEL_FULFILLMENT", { hasFulfillments: false });
    expect(status).toBe("OPEN");
  });

  it("a Stripe refund that starts PENDING moves the order only once refund.updated makes it SUCCESS", () => {
    const sale = tx("s1", "SALE", "SUCCESS", 10_000);
    const pending = financialAggregates([sale, tx("r1", "REFUND", "PENDING", 4_000, "s1")], totals(10_000, 6_000));
    expect(pending).toMatchObject({ financialStatus: "PAID", totalRefunded: 0, totalOutstanding: 0 });
    const done = financialAggregates([sale, tx("r1", "REFUND", "SUCCESS", 4_000, "s1")], totals(10_000, 6_000));
    expect(done).toMatchObject({ financialStatus: "PARTIALLY_REFUNDED", totalRefunded: 4_000, netPayment: 6_000, totalOutstanding: 0 });
  });

  it("a VOID recorded for more than the remainder never makes capturable negative or touches other authorizations", () => {
    const rows = [
      tx("a1", "AUTHORIZATION", "SUCCESS", 10_000),
      tx("c1", "CAPTURE", "SUCCESS", 6_000, "a1"),
      tx("v1", "VOID", "SUCCESS", 10_000, "a1"),
      tx("a2", "AUTHORIZATION", "SUCCESS", 2_000),
    ];
    expect(financialAggregates(rows, totals(12_000))).toMatchObject({ totalCapturable: 2_000, totalReceived: 6_000, financialStatus: "PARTIALLY_PAID" });
  });

  it("a capture that lands after its authorization was voided (webhook race) still counts as received", () => {
    const rows = [tx("a1", "AUTHORIZATION", "SUCCESS", 10_000), tx("v1", "VOID", "SUCCESS", 10_000, "a1"), tx("c1", "CAPTURE", "SUCCESS", 10_000, "a1")];
    expect(financialAggregates(rows, totals(10_000))).toMatchObject({ financialStatus: "PAID", totalCapturable: 0, totalOutstanding: 0 });
  });

  it("a zero-amount authorization on a non-zero order is not AUTHORIZED (nothing to capture)", () => {
    expect(financialAggregates([tx("a1", "AUTHORIZATION", "SUCCESS", 0)], totals(10_000)).financialStatus).toBe("PENDING");
    expect(financialAggregates([tx("a1", "AUTHORIZATION", "SUCCESS", 0)], totals(10_000, 10_000, true)).financialStatus).toBe("VOIDED");
    expect(financialAggregates([tx("a1", "AUTHORIZATION", "SUCCESS", 0)], totals(0)).financialStatus).toBe("PAID");
  });

  it("an expired authorization on a cancelled order is VOIDED; one voided and one expired is VOIDED", () => {
    const expired = tx("a1", "AUTHORIZATION", "SUCCESS", 10_000, null, { authorizationExpiresAt: NOW });
    expect(financialAggregates([expired], totals(10_000, 10_000, true), NOW).financialStatus).toBe("VOIDED");
    const rows = [expired, tx("a2", "AUTHORIZATION", "SUCCESS", 5_000), tx("v2", "VOID", "SUCCESS", 5_000, "a2")];
    expect(financialAggregates(rows, totals(15_000), NOW)).toMatchObject({ financialStatus: "VOIDED", totalCapturable: 0 });
  });

  it("CANCEL_ORDER applied twice to every status gives the same result as once", () => {
    for (const from of ALL_FO_STATUSES) {
      const once = nextFulfillmentOrderStatus(from, "CANCEL_ORDER");
      expect(nextFulfillmentOrderStatus(once, "CANCEL_ORDER")).toBe(once);
    }
  });

  it("1,000 fulfillment orders with large quantities are summed exactly", () => {
    const fos = Array.from({ length: 1_000 }, (_, i) => fo(i === 999 ? "OPEN" : "CLOSED", i === 999 ? 1 : 0));
    const fulfilled = lines(...Array.from({ length: 1_000 }, () => 1_000_000));
    expect(fulfillmentStatus(fos, fulfilled)).toBe("PARTIALLY_FULFILLED");
    expect(fulfillmentStatus(fos.slice(0, 999), fulfilled)).toBe("FULFILLED");
  });

  it("property: non-SUCCESS rows never change the aggregates, and capturable never exceeds what was authorized", () => {
    const rand = seeded(42);
    const kinds = ["AUTHORIZATION", "CAPTURE", "SALE", "VOID", "REFUND"] as const;
    const noiseStatuses = ["PENDING", "FAILURE", "ERROR", "AWAITING_RESPONSE", "UNKNOWN"] as const;
    for (let round = 0; round < 300; round++) {
      const rows: PaymentTransactionInput[] = [];
      const authIds: string[] = [];
      for (let i = 0; i < 1 + rand(6); i++) {
        const kind = kinds[rand(kinds.length)];
        const parent = (kind === "CAPTURE" || kind === "VOID") && authIds.length > 0 ? authIds[rand(authIds.length)] : null;
        const row = tx(`t${round}-${i}`, kind, "SUCCESS", rand(5_000), parent);
        if (kind === "AUTHORIZATION") authIds.push(row.id);
        rows.push(row);
      }
      const total = totals(rand(10_000));
      const base = financialAggregates(rows, total);
      const noise = rows.map((r, i) => ({ ...r, id: `${r.id}-n${i}`, status: noiseStatuses[rand(noiseStatuses.length)] }));
      expect(financialAggregates([...rows, ...noise], total)).toEqual(base);
      const authorized = rows.filter((r) => r.kind === "AUTHORIZATION").reduce((s, r) => s + r.amount, 0);
      expect(base.totalCapturable).toBeGreaterThanOrEqual(0);
      expect(base.totalCapturable).toBeLessThanOrEqual(authorized);
      expect(base.totalOutstanding).toBeGreaterThanOrEqual(0);
      if (base.financialStatus === "AUTHORIZED") expect(base.totalCapturable).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// Adversarial review 3 — bugs proven by failing tests, then fixed; plus a full lock-down of the state machine
// ---------------------------------------------------------------------------

describe("review 3: the PAID threshold follows what is currently owed on an open order", () => {
  // Reachable flow: an unpaid manual order has a line removed on the refund screen (maxRefundable is 0, so the
  // "refund" moves no money and only lowers currentTotalPrice), then "Mark as paid" records a SALE for the reduced
  // totalOutstanding. Before the fix the order read "Partially paid" with nothing outstanding and stayed in the
  // Unpaid tab forever. Shopify shows such an order as Paid.
  it("an unpaid order whose line was removed is PAID once the reduced total is received", () => {
    const r = financialAggregates([tx("m1", "SALE", "SUCCESS", 7_000)], totals(10_000, 7_000));
    expect(r).toMatchObject({ financialStatus: "PAID", totalReceived: 7_000, totalOutstanding: 0 });
  });

  it("an authorized order whose line was removed before capture is PAID after a final capture of the reduced total", () => {
    const rows = [
      tx("a1", "AUTHORIZATION", "SUCCESS", 10_000),
      tx("c1", "CAPTURE", "SUCCESS", 7_000, "a1"),
      tx("v1", "VOID", "SUCCESS", 3_000, "a1"),
    ];
    expect(financialAggregates(rows, totals(10_000, 7_000))).toMatchObject({ financialStatus: "PAID", totalCapturable: 0, totalOutstanding: 0 });
  });

  it("boundary: one minor unit short of the current total is PARTIALLY_PAID", () => {
    expect(financialAggregates([tx("m1", "SALE", "SUCCESS", 6_999)], totals(10_000, 7_000))).toMatchObject({
      financialStatus: "PARTIALLY_PAID",
      totalOutstanding: 1,
    });
  });

  it("a current total above the original (order edit adding items) is PARTIALLY_PAID until the new total is received", () => {
    const first = [tx("s1", "SALE", "SUCCESS", 10_000)];
    expect(financialAggregates(first, totals(10_000, 12_000))).toMatchObject({ financialStatus: "PARTIALLY_PAID", totalOutstanding: 2_000 });
    const second = [...first, tx("s2", "SALE", "SUCCESS", 2_000)];
    expect(financialAggregates(second, totals(10_000, 12_000))).toMatchObject({ financialStatus: "PAID", totalOutstanding: 0 });
  });

  it("a cancelled order keeps the original total as threshold: cancelling without a refund does not move the status", () => {
    // operations.cancelOrder zeroes currentTotalPrice; a deposit-only order must not turn "Paid" by being cancelled.
    expect(financialAggregates([tx("s1", "SALE", "SUCCESS", 3_000)], totals(10_000, 0, true)).financialStatus).toBe("PARTIALLY_PAID");
    expect(financialAggregates([tx("s1", "SALE", "SUCCESS", 10_000)], totals(10_000, 0, true)).financialStatus).toBe("PAID");
  });

  it("end to end: removed line, paid, fulfilled → PAID and closed as FULFILLED_AND_PAID", () => {
    const money = financialAggregates([tx("m1", "SALE", "SUCCESS", 7_000)], totals(10_000, 7_000));
    let foStatus = nextFulfillmentOrderStatus("OPEN", "REMOVE_UNFULFILLED"); // FO of the removed line
    expect(foStatus).toBe("CLOSED");
    foStatus = nextFulfillmentOrderStatus("OPEN", fulfillEventFor(1, 1)); // FO of the kept line
    const orderFulfillment = fulfillmentStatus([fo("CLOSED", 0), fo(foStatus, 0)], lines(0, 1));
    expect(money.financialStatus).toBe("PAID");
    expect(orderCloseReason({ fulfillmentStatus: orderFulfillment, totalOutstanding: money.totalOutstanding, lineItems: qty(0, 1) })).toBe(
      "FULFILLED_AND_PAID",
    );
  });

  it("property: on an open order with money received and nothing refunded, PAID ⟺ nothing outstanding", () => {
    const rand = seeded(7);
    for (let round = 0; round < 500; round++) {
      const totalPrice = rand(20_000);
      const currentTotalPrice = rand(3) === 0 ? totalPrice : rand(25_000);
      const rows = Array.from({ length: 1 + rand(3) }, (_, i) => tx(`s${round}-${i}`, "SALE", "SUCCESS", 1 + rand(9_000)));
      const r = financialAggregates(rows, totals(totalPrice, currentTotalPrice));
      expect(r.financialStatus === "PAID").toBe(r.totalOutstanding === 0);
      expect(["PAID", "PARTIALLY_PAID"]).toContain(r.financialStatus);
    }
  });
});

describe("review 3: transition context is validated on every event, after the legality check", () => {
  const bad = new Date("not a date");

  it("a bad `now` or fulfillAt is rejected even on events that do not read it", () => {
    expect(() => nextFulfillmentOrderStatus("OPEN", "FULFILL_ALL", { now: bad })).toThrow(OrderStatusInputError);
    expect(() => nextFulfillmentOrderStatus("OPEN", "HOLD", { fulfillAt: bad })).toThrow(OrderStatusInputError);
    expect(() => nextFulfillmentOrderStatus("SCHEDULED", "SCHEDULE_DUE", { now: bad })).toThrow(OrderStatusInputError);
    expect(() => nextFulfillmentOrderStatus("OPEN", "CANCEL_ORDER", { fulfillAt: bad })).toThrow(OrderStatusInputError);
  });

  it("a bad `now` is rejected on RELEASE_HOLD even when another hold keeps the FO ON_HOLD", () => {
    expect(() => nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { activeHoldsAfter: 1, now: bad })).toThrow(OrderStatusInputError);
    expect(() => nextFulfillmentOrderStatus("CLOSED", "CANCEL_FULFILLMENT", { hasFulfillments: true, now: bad })).toThrow(
      OrderStatusInputError,
    );
  });

  it("a bad activeHoldsAfter is rejected on events that do not read it", () => {
    expect(() => nextFulfillmentOrderStatus("OPEN", "HOLD", { activeHoldsAfter: -1 })).toThrow(OrderStatusInputError);
    expect(() => nextFulfillmentOrderStatus("OPEN", "REMOVE_UNFULFILLED", { activeHoldsAfter: 0.5 })).toThrow(OrderStatusInputError);
  });

  it("an illegal transition is still reported as illegal when the context is also bad", () => {
    expect(() => nextFulfillmentOrderStatus("CLOSED", "FULFILL_ALL", { now: bad })).toThrow(IllegalFulfillmentOrderTransitionError);
    expect(() => nextFulfillmentOrderStatus("OPEN", "RELEASE_HOLD", { fulfillAt: bad, activeHoldsAfter: -1 })).toThrow(
      IllegalFulfillmentOrderTransitionError,
    );
  });

  it("valid context on events that ignore it is accepted (boundary)", () => {
    const ctx = { now: NOW, fulfillAt: at(DAY), activeHoldsAfter: 0, hasFulfillments: true };
    expect(nextFulfillmentOrderStatus("OPEN", "FULFILL_ALL", ctx)).toBe("CLOSED");
    expect(nextFulfillmentOrderStatus("OPEN", "HOLD", ctx)).toBe("ON_HOLD");
    expect(nextFulfillmentOrderStatus("SCHEDULED", "SCHEDULE_DUE", ctx)).toBe("OPEN");
  });
});

describe("review 3: the full status × event matrix (default context)", () => {
  const ILLEGAL = "ILLEGAL" as const;
  type Outcome = FulfillmentOrderStatus | typeof ILLEGAL;
  const row = (
    FULFILL_PARTIAL: Outcome,
    FULFILL_ALL: Outcome,
    HOLD: Outcome,
    RELEASE_HOLD: Outcome,
    CANCEL_FULFILLMENT: Outcome,
    CANCEL_ORDER: Outcome,
    SCHEDULE_DUE: Outcome,
    REMOVE_UNFULFILLED: Outcome,
  ): Record<FulfillmentOrderEvent, Outcome> => ({
    FULFILL_PARTIAL,
    FULFILL_ALL,
    HOLD,
    RELEASE_HOLD,
    CANCEL_FULFILLMENT,
    CANCEL_ORDER,
    SCHEDULE_DUE,
    REMOVE_UNFULFILLED,
  });
  // columns: FULFILL_PARTIAL, FULFILL_ALL, HOLD, RELEASE_HOLD, CANCEL_FULFILLMENT, CANCEL_ORDER, SCHEDULE_DUE, REMOVE_UNFULFILLED
  const MATRIX: Record<FulfillmentOrderStatus, Record<FulfillmentOrderEvent, Outcome>> = {
    OPEN: row("IN_PROGRESS", "CLOSED", "ON_HOLD", ILLEGAL, ILLEGAL, "CANCELLED", ILLEGAL, "CLOSED"),
    IN_PROGRESS: row("IN_PROGRESS", "CLOSED", "ON_HOLD", ILLEGAL, "OPEN", "CANCELLED", ILLEGAL, "CLOSED"),
    SCHEDULED: row(ILLEGAL, ILLEGAL, "ON_HOLD", ILLEGAL, ILLEGAL, "CANCELLED", "OPEN", "CLOSED"),
    ON_HOLD: row(ILLEGAL, ILLEGAL, "ON_HOLD", "OPEN", "ON_HOLD", "CANCELLED", ILLEGAL, "CLOSED"),
    INCOMPLETE: row(ILLEGAL, ILLEGAL, "ON_HOLD", ILLEGAL, ILLEGAL, "CANCELLED", ILLEGAL, "CLOSED"),
    CLOSED: row(ILLEGAL, ILLEGAL, ILLEGAL, ILLEGAL, "OPEN", "CLOSED", ILLEGAL, ILLEGAL),
    CANCELLED: row(ILLEGAL, ILLEGAL, ILLEGAL, ILLEGAL, ILLEGAL, "CANCELLED", ILLEGAL, ILLEGAL),
  };

  it("covers every status and every event the engine exports", () => {
    expect(Object.keys(MATRIX).sort()).toEqual([...FULFILLMENT_ORDER_STATUSES].sort());
    for (const s of FULFILLMENT_ORDER_STATUSES) expect(Object.keys(MATRIX[s]).sort()).toEqual([...FULFILLMENT_ORDER_EVENTS].sort());
  });

  for (const from of FULFILLMENT_ORDER_STATUSES) {
    for (const event of FULFILLMENT_ORDER_EVENTS) {
      const expected = MATRIX[from][event];
      it(`${from} --${event}--> ${expected}`, () => {
        if (expected === ILLEGAL) {
          expect(() => nextFulfillmentOrderStatus(from, event)).toThrow(IllegalFulfillmentOrderTransitionError);
        } else {
          expect(nextFulfillmentOrderStatus(from, event)).toBe(expected);
        }
      });
    }
  }

  it("CANCELLED is terminal and CLOSED only reopens through CANCEL_FULFILLMENT", () => {
    const legal = (s: FulfillmentOrderStatus) => FULFILLMENT_ORDER_EVENTS.filter((e) => MATRIX[s][e] !== ILLEGAL);
    expect(legal("CANCELLED")).toEqual(["CANCEL_ORDER"]);
    expect(legal("CLOSED")).toEqual(["CANCEL_FULFILLMENT", "CANCEL_ORDER"]);
  });

  it("orderCancelled: false (and undefined) reproduce the default matrix exactly", () => {
    for (const from of FULFILLMENT_ORDER_STATUSES) {
      for (const event of FULFILLMENT_ORDER_EVENTS) {
        const expected = MATRIX[from][event];
        if (expected === ILLEGAL) {
          expect(() => nextFulfillmentOrderStatus(from, event, { orderCancelled: false })).toThrow(IllegalFulfillmentOrderTransitionError);
        } else {
          expect(nextFulfillmentOrderStatus(from, event, { orderCancelled: false })).toBe(expected);
        }
      }
    }
  });
});

describe("review 3: holds", () => {
  it("RELEASE_HOLD precedence: remaining holds > existing fulfillments > a future fulfillAt > OPEN", () => {
    expect(nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { activeHoldsAfter: 1, hasFulfillments: true, fulfillAt: at(-1), now: NOW })).toBe(
      "ON_HOLD",
    );
    expect(nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { activeHoldsAfter: 0, hasFulfillments: true, fulfillAt: at(DAY), now: NOW })).toBe(
      "IN_PROGRESS",
    );
    expect(nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { activeHoldsAfter: 0, hasFulfillments: false, fulfillAt: at(DAY), now: NOW })).toBe(
      "SCHEDULED",
    );
    expect(nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { activeHoldsAfter: 0, hasFulfillments: false, fulfillAt: at(-DAY), now: NOW })).toBe(
      "OPEN",
    );
  });

  it("a hold on a partly fulfilled FO: the order stays PARTIALLY_FULFILLED; release resumes IN_PROGRESS and the rest ships", () => {
    let status = nextFulfillmentOrderStatus("OPEN", fulfillEventFor(3, 1));
    status = nextFulfillmentOrderStatus(status, "HOLD");
    expect(status).toBe("ON_HOLD");
    expect(fulfillmentStatus([fo(status, 2)], lines(1))).toBe("PARTIALLY_FULFILLED");
    expect(() => nextFulfillmentOrderStatus(status, fulfillEventFor(2, 2))).toThrow(IllegalFulfillmentOrderTransitionError);
    status = nextFulfillmentOrderStatus(status, "RELEASE_HOLD", { activeHoldsAfter: 0, hasFulfillments: true });
    expect(status).toBe("IN_PROGRESS");
    status = nextFulfillmentOrderStatus(status, fulfillEventFor(2, 2));
    expect(status).toBe("CLOSED");
    expect(fulfillmentStatus([fo(status, 0)], lines(3))).toBe("FULFILLED");
  });

  it("order-level ON_HOLD needs every open FO held; releasing one of two makes the order UNFULFILLED", () => {
    expect(fulfillmentStatus([fo("ON_HOLD", 1), fo("ON_HOLD", 2)], lines(0, 0))).toBe("ON_HOLD");
    const released = nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { activeHoldsAfter: 0 });
    expect(fulfillmentStatus([fo(released, 1), fo("ON_HOLD", 2)], lines(0, 0))).toBe("UNFULFILLED");
  });

  it("an awaiting-payment hold created at placement is released by payment: ON_HOLD → OPEN, or SCHEDULED when fulfillAt is ahead", () => {
    const held = initialFulfillmentOrderStatus({ onHold: true });
    expect(held).toBe("ON_HOLD");
    expect(nextFulfillmentOrderStatus(held, "RELEASE_HOLD", { activeHoldsAfter: 0, fulfillAt: null, now: NOW })).toBe("OPEN");
    const heldScheduled = initialFulfillmentOrderStatus({ onHold: true, fulfillAt: at(DAY), now: NOW });
    expect(nextFulfillmentOrderStatus(heldScheduled, "RELEASE_HOLD", { activeHoldsAfter: 0, fulfillAt: at(DAY), now: NOW })).toBe("SCHEDULED");
  });

  it("releasing a hold row left on a CLOSED FO is not a status transition (callers release the row without calling the engine)", () => {
    const closedHeld = nextFulfillmentOrderStatus("ON_HOLD", "REMOVE_UNFULFILLED");
    expect(closedHeld).toBe("CLOSED");
    expect(() => nextFulfillmentOrderStatus(closedHeld, "RELEASE_HOLD", { activeHoldsAfter: 0 })).toThrow(IllegalFulfillmentOrderTransitionError);
  });
});

describe("review 3: scheduled fulfillment", () => {
  it("a scheduled FO cannot be fulfilled until SCHEDULE_DUE (job or 'fulfill now'), which cannot fire twice", () => {
    let status = initialFulfillmentOrderStatus({ fulfillAt: at(DAY), now: NOW });
    expect(status).toBe("SCHEDULED");
    expect(fulfillmentStatus([fo(status, 2)], lines(0))).toBe("SCHEDULED");
    expect(() => nextFulfillmentOrderStatus(status, fulfillEventFor(2, 1))).toThrow(IllegalFulfillmentOrderTransitionError);
    status = nextFulfillmentOrderStatus(status, "SCHEDULE_DUE");
    expect(status).toBe("OPEN");
    expect(() => nextFulfillmentOrderStatus(status, "SCHEDULE_DUE")).toThrow(IllegalFulfillmentOrderTransitionError);
    expect(nextFulfillmentOrderStatus(status, fulfillEventFor(2, 1))).toBe("IN_PROGRESS");
  });

  it("fulfillAt exactly at `now` is due (OPEN), one millisecond later is SCHEDULED", () => {
    expect(initialFulfillmentOrderStatus({ fulfillAt: NOW, now: NOW })).toBe("OPEN");
    expect(initialFulfillmentOrderStatus({ fulfillAt: at(1), now: NOW })).toBe("SCHEDULED");
  });

  it("a scheduled FO whose units are all removed closes; with nothing fulfilled the order reads UNFULFILLED", () => {
    const status = nextFulfillmentOrderStatus("SCHEDULED", "REMOVE_UNFULFILLED");
    expect(status).toBe("CLOSED");
    expect(fulfillmentStatus([fo(status, 0)], lines(0))).toBe("UNFULFILLED");
  });

  it("the engine only knows fulfillAt: after 'fulfill now' a caller that keeps a future fulfillAt sends a released FO back to SCHEDULED", () => {
    // Documented behaviour: the "fulfill now" writer must set fulfillAt to now (or null) when it opens the FO early.
    const opened = nextFulfillmentOrderStatus("SCHEDULED", "SCHEDULE_DUE");
    const held = nextFulfillmentOrderStatus(opened, "HOLD");
    expect(nextFulfillmentOrderStatus(held, "RELEASE_HOLD", { fulfillAt: at(DAY), now: NOW })).toBe("SCHEDULED");
    expect(nextFulfillmentOrderStatus(held, "RELEASE_HOLD", { fulfillAt: NOW, now: NOW })).toBe("OPEN");
  });

  it("a due job that read SCHEDULED before a concurrent cancel cannot open the FO once it passes orderCancelled", () => {
    expect(() => nextFulfillmentOrderStatus("SCHEDULED", "SCHEDULE_DUE", { orderCancelled: true })).toThrow(IllegalFulfillmentOrderTransitionError);
    expect(nextFulfillmentOrderStatus("SCHEDULED", "CANCEL_ORDER", { orderCancelled: true })).toBe("CANCELLED");
  });
});

describe("review 3: cancelling freezes the order's fulfillment orders end to end", () => {
  it("after the cancel flow maps every FO, nothing can reopen, fulfil, hold, release or schedule them", () => {
    const before: FulfillmentOrderStatus[] = ["OPEN", "IN_PROGRESS", "SCHEDULED", "ON_HOLD", "CLOSED"];
    const after = before.map((s) => nextFulfillmentOrderStatus(s, "CANCEL_ORDER", { orderCancelled: true }));
    expect(after).toEqual(["CANCELLED", "CANCELLED", "CANCELLED", "CANCELLED", "CLOSED"]);
    for (const s of after) {
      for (const event of FULFILLMENT_ORDER_EVENTS.filter((e) => e !== "CANCEL_ORDER")) {
        expect(() => nextFulfillmentOrderStatus(s, event, { orderCancelled: true, hasFulfillments: true })).toThrow(
          IllegalFulfillmentOrderTransitionError,
        );
      }
    }
    expect(fulfillmentStatus(after.map((s) => fo(s, 0)), lines(0, 0, 0, 0, 2))).toBe("FULFILLED");
  });

  it("the cancelled-order check comes after input validation: unknown statuses and events stay input errors", () => {
    expect(() => nextFulfillmentOrderStatus("WAITING" as FulfillmentOrderStatus, "HOLD", { orderCancelled: true })).toThrow(OrderStatusInputError);
    expect(() => nextFulfillmentOrderStatus("OPEN", "SHIP" as FulfillmentOrderEvent, { orderCancelled: true })).toThrow(OrderStatusInputError);
  });
});

describe("review 3: partial captures and voids", () => {
  it("a pending second capture stays capturable (PARTIALLY_PAID) until it succeeds (PAID)", () => {
    const base = [tx("a1", "AUTHORIZATION", "SUCCESS", 10_000), tx("c1", "CAPTURE", "SUCCESS", 4_000, "a1")];
    expect(financialAggregates([...base, tx("c2", "CAPTURE", "PENDING", 6_000, "a1")], totals(10_000))).toMatchObject({
      financialStatus: "PARTIALLY_PAID",
      totalReceived: 4_000,
      totalCapturable: 6_000,
      totalOutstanding: 6_000,
    });
    expect(financialAggregates([...base, tx("c2", "CAPTURE", "SUCCESS", 6_000, "a1")], totals(10_000))).toMatchObject({
      financialStatus: "PAID",
      totalCapturable: 0,
      totalOutstanding: 0,
    });
  });

  it("a gift card plus a smaller card authorization is PAID once the card amount is captured", () => {
    const rows = [tx("g1", "SALE", "SUCCESS", 2_000), tx("a1", "AUTHORIZATION", "SUCCESS", 8_000), tx("c1", "CAPTURE", "SUCCESS", 8_000, "a1")];
    expect(financialAggregates(rows, totals(10_000))).toMatchObject({ financialStatus: "PAID", totalReceived: 10_000, totalCapturable: 0 });
  });

  it("refunding a final partial capture in full is REFUNDED with nothing capturable left", () => {
    const rows = [
      tx("a1", "AUTHORIZATION", "SUCCESS", 10_000),
      tx("c1", "CAPTURE", "SUCCESS", 6_000, "a1"),
      tx("v1", "VOID", "SUCCESS", 4_000, "a1"),
      tx("r1", "REFUND", "SUCCESS", 6_000, "c1"),
    ];
    expect(financialAggregates(rows, totals(10_000, 0))).toEqual({
      totalReceived: 6_000,
      totalRefunded: 6_000,
      totalCapturable: 0,
      netPayment: 0,
      totalOutstanding: 0,
      financialStatus: "REFUNDED",
    });
  });

  it("re-authorizing after a void: the new authorization makes the order AUTHORIZED again and its capture PAID", () => {
    const voided = [tx("a1", "AUTHORIZATION", "SUCCESS", 10_000), tx("v1", "VOID", "SUCCESS", 10_000, "a1")];
    expect(financialAggregates(voided, totals(10_000)).financialStatus).toBe("VOIDED");
    const reauth = [...voided, tx("a2", "AUTHORIZATION", "SUCCESS", 10_000)];
    expect(financialAggregates(reauth, totals(10_000))).toMatchObject({ financialStatus: "AUTHORIZED", totalCapturable: 10_000 });
    expect(financialAggregates([...reauth, tx("c2", "CAPTURE", "SUCCESS", 10_000, "a2")], totals(10_000))).toMatchObject({
      financialStatus: "PAID",
      totalCapturable: 0,
    });
  });

  it("a voided authorization followed by a manual payment for the full amount is PAID (VOIDED only holds while unpaid)", () => {
    const rows = [tx("a1", "AUTHORIZATION", "SUCCESS", 10_000), tx("v1", "VOID", "SUCCESS", 10_000, "a1"), tx("m1", "SALE", "SUCCESS", 10_000)];
    expect(financialAggregates(rows, totals(10_000))).toMatchObject({ financialStatus: "PAID", totalCapturable: 0, totalOutstanding: 0 });
  });

  it("totalCapturable is the authorization remainder, not capped by what is still owed", () => {
    // A line removed before capture lowers currentTotalPrice, not the authorization; the capture amount is the caller's call.
    const r = financialAggregates([tx("a1", "AUTHORIZATION", "SUCCESS", 10_000)], totals(10_000, 7_000));
    expect(r).toMatchObject({ financialStatus: "AUTHORIZED", totalCapturable: 10_000, totalOutstanding: 7_000 });
  });
});

describe("review 3: refunds larger than what was received", () => {
  it("an over-refund is REFUNDED, netPayment goes negative and the excess shows as outstanding (spec formula)", () => {
    const rows = [tx("s1", "SALE", "SUCCESS", 10_000), tx("r1", "REFUND", "SUCCESS", 10_000, "s1"), tx("r2", "REFUND", "SUCCESS", 500, "s1")];
    expect(financialAggregates(rows, totals(10_000, 0))).toEqual({
      totalReceived: 10_000,
      totalRefunded: 10_500,
      totalCapturable: 0,
      netPayment: -500,
      totalOutstanding: 500,
      financialStatus: "REFUNDED",
    });
  });

  it("a refund above a partial payment is REFUNDED; one minor unit below it is PARTIALLY_REFUNDED", () => {
    const paid = tx("s1", "SALE", "SUCCESS", 3_000);
    expect(financialAggregates([paid, tx("r1", "REFUND", "SUCCESS", 3_001, "s1")], totals(10_000, 0)).financialStatus).toBe("REFUNDED");
    expect(financialAggregates([paid, tx("r1", "REFUND", "SUCCESS", 2_999, "s1")], totals(10_000, 0)).financialStatus).toBe(
      "PARTIALLY_REFUNDED",
    );
  });

  it("refund status ignores the PAID threshold: a partial refund of an underpaid order is PARTIALLY_REFUNDED, not PARTIALLY_PAID", () => {
    const rows = [tx("s1", "SALE", "SUCCESS", 5_000), tx("r1", "REFUND", "SUCCESS", 1_000, "s1")];
    expect(financialAggregates(rows, totals(10_000, 9_000))).toMatchObject({ financialStatus: "PARTIALLY_REFUNDED", totalOutstanding: 5_000 });
  });

  it("a cancelled order refunded in full is REFUNDED with nothing outstanding", () => {
    const rows = [tx("s1", "SALE", "SUCCESS", 10_000), tx("r1", "REFUND", "SUCCESS", 10_000, "s1")];
    expect(financialAggregates(rows, totals(10_000, 0, true))).toMatchObject({ financialStatus: "REFUNDED", totalOutstanding: 0 });
  });
});

describe("review 3: closing rules", () => {
  it("a fulfilled, paid order reopens (close reason null) when its fulfillment is cancelled", () => {
    const money = financialAggregates([tx("s1", "SALE", "SUCCESS", 2_000)], totals(2_000));
    expect(orderCloseReason({ fulfillmentStatus: fulfillmentStatus([fo("CLOSED", 0)], lines(2)), totalOutstanding: 0, lineItems: qty(2) })).toBe(
      "FULFILLED_AND_PAID",
    );
    const reopened = nextFulfillmentOrderStatus("CLOSED", "CANCEL_FULFILLMENT", { hasFulfillments: false });
    const status = fulfillmentStatus([fo(reopened, 2)], lines(0));
    expect(status).toBe("UNFULFILLED");
    expect(orderCloseReason({ fulfillmentStatus: status, totalOutstanding: money.totalOutstanding, lineItems: qty(2) })).toBeNull();
  });

  it("a fulfilled but PARTIALLY_PAID order stays open until the balance arrives", () => {
    const partial = financialAggregates([tx("s1", "SALE", "SUCCESS", 4_000)], totals(10_000));
    expect(partial.financialStatus).toBe("PARTIALLY_PAID");
    expect(orderShouldClose({ fulfillmentStatus: "FULFILLED", totalOutstanding: partial.totalOutstanding, lineItems: qty(1) })).toBe(false);
    const full = financialAggregates([tx("s1", "SALE", "SUCCESS", 4_000), tx("s2", "SALE", "SUCCESS", 6_000)], totals(10_000));
    expect(orderShouldClose({ fulfillmentStatus: "FULFILLED", totalOutstanding: full.totalOutstanding, lineItems: qty(1) })).toBe(true);
  });

  it("a fulfilled order whose authorization lapsed stays open: the money is outstanding again", () => {
    const rows = [tx("a1", "AUTHORIZATION", "SUCCESS", 10_000, null, { authorizationExpiresAt: at(-1) })];
    const money = financialAggregates(rows, totals(10_000), NOW);
    expect(money).toMatchObject({ financialStatus: "VOIDED", totalOutstanding: 10_000 });
    expect(orderShouldClose({ fulfillmentStatus: "FULFILLED", totalOutstanding: money.totalOutstanding, lineItems: qty(1) })).toBe(false);
  });

  it("an overpaid fulfilled order (refund owed) closes: nothing is outstanding", () => {
    const money = financialAggregates([tx("s1", "SALE", "SUCCESS", 12_000)], totals(10_000));
    expect(orderCloseReason({ fulfillmentStatus: "FULFILLED", totalOutstanding: money.totalOutstanding, lineItems: qty(1) })).toBe(
      "FULFILLED_AND_PAID",
    );
  });

  it("the fulfillment status is validated before the cancelled shortcut", () => {
    expect(() =>
      orderCloseReason({ fulfillmentStatus: "DONE" as OrderFulfillmentStatus, totalOutstanding: 0, lineItems: qty(1), cancelled: true }),
    ).toThrow(OrderStatusInputError);
  });

  it("every valid fulfillment status is accepted", () => {
    for (const s of ["UNFULFILLED", "PARTIALLY_FULFILLED", "FULFILLED", "ON_HOLD", "SCHEDULED"] as const) {
      expect(() => orderCloseReason({ fulfillmentStatus: s, totalOutstanding: 0, lineItems: qty(1) })).not.toThrow();
    }
  });
});
