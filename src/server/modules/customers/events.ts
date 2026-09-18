import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { UserError } from "@/lib/action";
import { actorEventColumns, type ActorInput } from "@/server/modules/staff/actor";

type Tx = Prisma.TransactionClient;

/**
 * A user-facing error about input fields ("email", "address.city" …); the customer actions turn it
 * into an ActionResult with fieldErrors. `message` is the first problem.
 */
export class CustomerFieldError extends UserError {
  fieldErrors: Record<string, string[]>;
  constructor(field: string | Record<string, string[]>, message?: string) {
    const fieldErrors = typeof field === "string" ? { [field]: [message ?? "Check this field"] } : field;
    super(message ?? Object.values(fieldErrors)[0]?.[0] ?? "Please fix the highlighted fields.");
    this.fieldErrors = fieldErrors;
  }
}

/**
 * Customer timeline entry (same shape as logOrderEvent in the orders module, subject CUSTOMER).
 *
 * `userId` is the staff user id most callers have; `actor` is for the callers that know whether a
 * person or an app did it (see src/server/modules/staff/actor.ts). Pass one or the other.
 */
export function logCustomerEvent(
  tx: Tx,
  storeId: string,
  customerId: string,
  action: string,
  message: string,
  opts: { userId?: string | null; actor?: ActorInput; critical?: boolean; arguments?: Prisma.InputJsonValue } = {},
) {
  return tx.event.create({
    data: {
      storeId,
      subjectType: "CUSTOMER",
      subjectId: customerId,
      action,
      message,
      ...actorEventColumns(opts.actor ?? opts.userId),
      criticalAlert: opts.critical ?? false,
      arguments: opts.arguments ?? [],
    },
  });
}

/** Prisma error code (P2002 unique violation, P2025 not found), else null. */
export function prismaCode(e: unknown) {
  return e && typeof e === "object" && "code" in e && typeof e.code === "string" ? e.code : null;
}

/** Map a unique violation on Customer to the field it is about. */
export function uniqueViolationField(e: unknown): "email" | "phone" | null {
  if (prismaCode(e) !== "P2002") return null;
  const text = `${e instanceof Error ? e.message : ""} ${JSON.stringify((e as { meta?: unknown }).meta ?? {})}`;
  if (/phone/i.test(text)) return "phone";
  if (/email/i.test(text)) return "email";
  return null;
}
