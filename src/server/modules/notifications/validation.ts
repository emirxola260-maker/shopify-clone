import * as z from "zod";
import { INTRO_MAX, SENDABLE_KINDS, SUBJECT_MAX, notificationInfo, type SendableKind } from "./catalog";
import { templateProblem } from "./placeholders";

/**
 * What the notification editor sends: the subject template ("" → the default subject) and the
 * intro message ("" → no intro). Pure, so the editor shows the same errors the save action returns.
 */
export const notificationDraftSchema = z.object({
  subject: z.string().max(SUBJECT_MAX, `Use ${SUBJECT_MAX} characters or fewer`),
  intro: z.string().max(INTRO_MAX, `Use ${INTRO_MAX.toLocaleString("en-US")} characters or fewer`),
});
export type NotificationDraft = z.infer<typeof notificationDraftSchema>;

export const saveNotificationSchema = notificationDraftSchema.extend({
  kind: z.enum(SENDABLE_KINDS),
  enabled: z.boolean(),
});
export type SaveNotificationInput = z.infer<typeof saveNotificationSchema>;

/** Placeholder problems in a draft, keyed by field ("subject", "intro"); empty when it can be saved. */
export function draftErrors(kind: SendableKind, draft: NotificationDraft): Record<string, string[]> {
  const allowed = notificationInfo(kind).placeholders;
  const errors: Record<string, string[]> = {};
  const subject = templateProblem(draft.subject, allowed);
  if (subject) errors.subject = [subject];
  const intro = templateProblem(draft.intro, allowed);
  if (intro) errors.intro = [intro];
  return errors;
}
