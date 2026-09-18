import "server-only";
import type { NotificationKind } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { actorEventColumns, actorLabel, type NamedActorInput } from "@/server/modules/staff/actor";
import { canDisable, notificationInfo, type SendableKind } from "./catalog";
import { cleanIntro, cleanSubject, interpolate, type PlaceholderValues } from "./placeholders";
import { draftErrors, type SaveNotificationInput } from "./validation";

/**
 * A store's NotificationTemplate rows (one per kind at most; no row means the built-in email).
 * Every query is scoped by storeId.
 */

type TemplateRow = { enabled: boolean; subject: string | null; body: string | null };

export type NotificationOverrides = {
  /** false only for kinds the store may turn off (see catalog `control`) */
  enabled: boolean;
  /** the store's subject with its placeholders filled in; null → use the default subject */
  subject: string | null;
  /** the store's intro message with its placeholders filled in; null → no intro */
  intro: string | null;
  customized: boolean;
};

const where = (storeId: string, kind: NotificationKind) => ({ storeId_kind_channel: { storeId, kind, channel: "EMAIL" as const } });

/** Apply one template row (or none) to the values of a specific email. */
export function applyTemplate(kind: NotificationKind, row: TemplateRow | null, vars: PlaceholderValues): NotificationOverrides {
  const subject = row?.subject ? cleanSubject(interpolate(row.subject, vars)) : "";
  return {
    // kinds that can't be turned off are always sent, whatever an old row says
    enabled: canDisable(kind) ? (row?.enabled ?? true) : true,
    subject: subject || null,
    intro: row?.body ? cleanIntro(interpolate(row.body, vars)) : null,
    customized: Boolean(row?.subject || row?.body),
  };
}

/**
 * The store's overrides for one kind, filled in with `vars`. Used by every sender, including the
 * login code email in src/server/auth.ts (through sendCustomerLoginCode).
 */
export async function notificationOverrides(storeId: string, kind: NotificationKind, vars: PlaceholderValues): Promise<NotificationOverrides> {
  const row = await db.notificationTemplate.findUnique({ where: where(storeId, kind), select: { enabled: true, subject: true, body: true } });
  return applyTemplate(kind, row, vars);
}

/** The built-in subject for `kind`, filled in with `vars`. */
export function defaultSubject(kind: NotificationKind, vars: PlaceholderValues): string {
  return cleanSubject(interpolate(notificationInfo(kind).defaultSubject, vars));
}

export async function listNotificationTemplates(storeId: string) {
  return db.notificationTemplate.findMany({ where: { storeId, channel: "EMAIL" }, select: { kind: true, enabled: true, subject: true, body: true, updatedAt: true } });
}

export async function getNotificationTemplate(storeId: string, kind: SendableKind) {
  return db.notificationTemplate.findUnique({ where: where(storeId, kind), select: { enabled: true, subject: true, body: true, updatedAt: true } });
}

/** Field errors a save would be refused with (placeholders), as a UserError the action can map. */
export class NotificationFieldError extends UserError {
  constructor(public fieldErrors: Record<string, string[]>) {
    super(Object.values(fieldErrors)[0]?.[0] ?? "Please fix the highlighted fields.");
  }
}


/**
 * Save a store's version of one notification. A subject equal to the default, an empty subject and
 * an empty intro all mean "built-in"; a row that is back to every default is deleted, so the list
 * page's "Customized" badge only shows real changes.
 */
export async function saveNotificationTemplate(storeId: string, input: SaveNotificationInput, actor: NamedActorInput) {
  const info = notificationInfo(input.kind);
  const errors = draftErrors(input.kind, input);
  if (Object.keys(errors).length) throw new NotificationFieldError(errors);
  if (!input.enabled && !canDisable(input.kind)) {
    throw new UserError(info.control === "checkout" ? `Turn ${info.title.toLowerCase()} emails on or off in Settings › Checkout.` : `${info.title} emails can't be turned off.`);
  }
  const typed = cleanSubject(input.subject);
  const subject = typed && typed !== info.defaultSubject ? typed : null;
  const body = cleanIntro(input.intro);
  const enabled = input.enabled;

  return db.$transaction(async (tx) => {
    const before = await tx.notificationTemplate.findUnique({ where: where(storeId, input.kind) });
    const prev = { enabled: before?.enabled ?? true, subject: before?.subject ?? null, body: before?.body ?? null };
    if (prev.enabled === enabled && prev.subject === subject && prev.body === body) return { enabled, subject, body, changed: false };

    if (enabled && !subject && !body) await tx.notificationTemplate.deleteMany({ where: { storeId, kind: input.kind, channel: "EMAIL" } });
    else
      await tx.notificationTemplate.upsert({
        where: where(storeId, input.kind),
        create: { storeId, kind: input.kind, channel: "EMAIL", enabled, subject, body },
        update: { enabled, subject, body },
      });

    const what = prev.enabled !== enabled ? (enabled ? "turned on" : "turned off") : "edited";
    const extra = prev.enabled !== enabled && (prev.subject !== subject || prev.body !== body) ? " and edited" : "";
    await tx.event.create({
      data: {
        storeId,
        subjectType: "STORE",
        subjectId: storeId,
        action: "notification_updated",
        message: `${actorLabel(actor) ?? "Someone"} ${what}${extra} the ${info.title} email notification`,
        ...actorEventColumns(actor),
        arguments: { kind: input.kind },
      },
    });
    return { enabled, subject, body, changed: true };
  });
}

/** Back to the built-in email: enabled, default subject, no intro. */
export async function revertNotificationTemplate(storeId: string, kind: SendableKind, actor: NamedActorInput) {
  const info = notificationInfo(kind);
  return db.$transaction(async (tx) => {
    const { count } = await tx.notificationTemplate.deleteMany({ where: { storeId, kind, channel: "EMAIL" } });
    if (count) {
      await tx.event.create({
        data: {
          storeId,
          subjectType: "STORE",
          subjectId: storeId,
          action: "notification_reverted",
          message: `${actorLabel(actor) ?? "Someone"} reverted the ${info.title} email notification to its default`,
          ...actorEventColumns(actor),
          arguments: { kind },
        },
      });
    }
    return { reverted: count > 0 };
  });
}
