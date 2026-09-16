import "server-only";
import { UserError } from "@/lib/action";

/**
 * A user-facing error about specific fields ("name", "validations.max", "custom.care_guide" …).
 * The custom-data actions turn it into an ActionResult with fieldErrors; `message` is the first
 * problem so a plain toast still says something useful.
 */
export class MetafieldFieldError extends UserError {
  fieldErrors: Record<string, string[]>;
  constructor(fieldErrors: Record<string, string>, message?: string) {
    const entries = Object.entries(fieldErrors);
    super(message ?? (entries.length === 1 ? entries[0][1] : "Please fix the highlighted fields."));
    this.fieldErrors = Object.fromEntries(entries.map(([k, v]) => [k, [v]]));
  }
}

/** Prisma error code (P2002 unique violation, P2025 not found), else null. */
export function prismaCode(e: unknown): string | null {
  return e && typeof e === "object" && "code" in e && typeof (e as { code: unknown }).code === "string" ? (e as { code: string }).code : null;
}
