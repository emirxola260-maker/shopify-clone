import { vi } from "vitest";

/**
 * In-memory stand-in for the Stripe API calls the checkout makes (PaymentIntents, charges,
 * refunds). Tests mock "@/server/payments/stripe" so getStripe() returns `fakeStripe`, then
 * drive the buyer's side with succeed()/decline().
 */

export type FakeIntent = {
  id: string;
  object: "payment_intent";
  client_secret: string;
  amount: number;
  currency: string;
  capture_method: string;
  metadata: Record<string, string>;
  status: string;
  livemode: boolean;
  created: number;
  latest_charge: unknown;
  amount_received: number;
  amount_capturable: number;
  last_payment_error: { message: string } | null;
};

export const intents = new Map<string, FakeIntent>();
let seq = 0;

const charge = (id: string) => ({ id: `ch_${id}`, payment_method_details: { card: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2030, country: "US" } }, balance_transaction: "txn_fake" });

export const fakeStripe = {
  paymentIntents: {
    create: vi.fn(async (params: { amount: number; currency: string; capture_method: string; metadata: Record<string, string> }) => {
      const id = `pi_fake_${Date.now().toString(36)}_${++seq}`;
      const pi: FakeIntent = {
        id,
        object: "payment_intent",
        client_secret: `${id}_secret`,
        amount: params.amount,
        currency: params.currency,
        capture_method: params.capture_method,
        metadata: { ...params.metadata },
        status: "requires_payment_method",
        livemode: false,
        created: Math.floor(Date.now() / 1000),
        latest_charge: null,
        amount_received: 0,
        amount_capturable: 0,
        last_payment_error: null,
      };
      intents.set(id, pi);
      return { ...pi };
    }),
    retrieve: vi.fn(async (id: string) => {
      const pi = intents.get(id);
      if (!pi) throw new Error(`No such payment_intent: ${id}`);
      return { ...pi };
    }),
    update: vi.fn(async (id: string, params: { amount?: number; metadata?: Record<string, string> }) => {
      const pi = intents.get(id)!;
      pi.amount = params.amount ?? pi.amount;
      pi.metadata = { ...pi.metadata, ...(params.metadata ?? {}) };
      return { ...pi };
    }),
    cancel: vi.fn(async (id: string) => {
      const pi = intents.get(id)!;
      pi.status = "canceled";
      return { ...pi };
    }),
  },
  charges: { retrieve: vi.fn(async (id: string) => charge(id)) },
  refunds: { create: vi.fn(), list: vi.fn(async () => ({ data: [] })) },
};

/** The buyer confirms the card: captured now, or authorized when the store captures manually. */
export function succeed(id: string) {
  const pi = intents.get(id)!;
  if (pi.capture_method === "manual") {
    pi.status = "requires_capture";
    pi.amount_capturable = pi.amount;
  } else {
    pi.status = "succeeded";
    pi.amount_received = pi.amount;
  }
  pi.latest_charge = charge(id);
  return { ...pi };
}

export function decline(id: string) {
  const pi = intents.get(id)!;
  pi.status = "requires_payment_method";
  pi.last_payment_error = { message: "Your card was declined." };
}

/**
 * A `charge.dispute.*` payload, shaped after Stripe's own `Dispute` object
 * (`node_modules/stripe/esm/resources/Disputes.d.ts`): `amount` and `currency` are the held money,
 * `charge` and `payment_intent` are the two ways back to our order, `reason` and `status` are free
 * strings with documented values, and the evidence deadline lives at `evidence_details.due_by` as
 * unix seconds — `null` when the bank allows no response at all.
 *
 * No API call stands behind it: Stripe pushes the whole dispute in the event, so nothing is fetched
 * back. `balance_transactions`, `evidence` and the rest of the object are left out because nothing
 * in this app reads them.
 */
export function dispute(params: {
  paymentIntentId?: string | null;
  chargeId?: string | null;
  amount: number;
  currency?: string;
  reason?: string;
  status?: string;
  /** Unix seconds, or null for a dispute with no response window. */
  dueBy?: number | null;
  /**
   * When the bank opened it, in unix seconds — Stripe's own `created` (a required `number` on
   * `Stripe.Dispute`, `node_modules/stripe/esm/resources/Disputes.d.ts:54`). Defaults to now; a
   * test that wants the gap between the bank's date and ours puts it in the past. `null` leaves
   * the key off the payload altogether, which is how a delivery that carries no date looks.
   */
  created?: number | null;
  id?: string;
}) {
  return {
    id: params.id ?? `dp_fake_${Date.now().toString(36)}_${++seq}`,
    object: "dispute" as const,
    amount: params.amount,
    currency: params.currency ?? "usd",
    charge: params.chargeId ?? (params.paymentIntentId ? `ch_${params.paymentIntentId}` : null),
    payment_intent: params.paymentIntentId ?? null,
    reason: params.reason ?? "fraudulent",
    status: params.status ?? "needs_response",
    evidence_details: { due_by: params.dueBy === undefined ? Math.floor(Date.now() / 1000) + 10 * 86_400 : params.dueBy, has_evidence: false, past_due: false, submission_count: 0 },
    is_charge_refundable: true,
    livemode: false,
    ...(params.created === null ? {} : { created: params.created ?? Math.floor(Date.now() / 1000) }),
    metadata: {},
  };
}
