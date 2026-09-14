import "server-only";
import { UserError } from "@/lib/action";

/**
 * Better Auth's organization endpoints speak about "organizations"; staff see "stores". Known
 * error codes get a message written for the admin, anything else keeps Better Auth's message
 * with the vocabulary swapped.
 */
const MESSAGES: Record<string, string> = {
  USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION: "That person is already a staff member of this store.",
  USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION: "That email already has a pending invitation. Resend it from Pending invitations.",
  YOU_ARE_NOT_ALLOWED_TO_INVITE_USER_WITH_THIS_ROLE: "Only a store owner can invite another owner.",
  YOU_ARE_NOT_ALLOWED_TO_INVITE_USERS_TO_THIS_ORGANIZATION: "You don't have permission to invite staff.",
  YOU_ARE_NOT_ALLOWED_TO_CANCEL_THIS_INVITATION: "You don't have permission to cancel invitations.",
  INVITATION_NOT_FOUND: "This invitation is no longer valid.",
  INVITATION_LIMIT_REACHED: "This store has too many pending invitations. Cancel some before inviting more.",
  YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION: "This invitation was sent to a different email address.",
  EMAIL_VERIFICATION_REQUIRED_BEFORE_ACCEPTING_OR_REJECTING_INVITATION: "Verify your email address before accepting this invitation.",
  ORGANIZATION_MEMBERSHIP_LIMIT_REACHED: "This store has reached its staff limit.",
  MEMBER_NOT_FOUND: "Staff member not found.",
  YOU_ARE_NOT_ALLOWED_TO_UPDATE_THIS_MEMBER: "You can't change this staff member's role.",
  YOU_ARE_NOT_ALLOWED_TO_DELETE_THIS_MEMBER: "You can't remove this staff member.",
  YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER: "A store needs at least one owner. Make someone else an owner first.",
  YOU_CANNOT_LEAVE_THE_ORGANIZATION_WITHOUT_AN_OWNER: "A store needs at least one owner. Make someone else an owner first.",
  ROLE_NOT_FOUND: "That role no longer exists. Reload the page and choose another one.",
  ROLE_NAME_IS_ALREADY_TAKEN: "A role with that name already exists.",
  ROLE_IS_ASSIGNED_TO_MEMBERS: "This role is assigned to staff. Give them a different role before deleting it.",
  CANNOT_DELETE_A_PRE_DEFINED_ROLE: "Built-in roles can't be deleted.",
  TOO_MANY_ROLES: "This store has reached the limit of 50 custom roles.",
  INVALID_RESOURCE: "The role includes a permission this store doesn't support.",
  YOU_ARE_NOT_ALLOWED_TO_CREATE_A_ROLE: "You can only create roles with permissions you have yourself.",
  YOU_ARE_NOT_ALLOWED_TO_UPDATE_A_ROLE: "You can only give a role permissions you have yourself.",
  YOU_ARE_NOT_ALLOWED_TO_DELETE_A_ROLE: "You don't have permission to delete roles.",
  YOU_ARE_NOT_ALLOWED_TO_LIST_A_ROLE: "You don't have permission to view roles.",
};

type AuthApiError = Error & { status?: string | number; body?: { code?: string; message?: string } };

function isAuthApiError(e: unknown): e is AuthApiError {
  return e instanceof Error && e.name === "APIError";
}

/** Admin-facing message for a Better Auth API error. */
export function authErrorMessage(e: AuthApiError): string {
  const code = e.body?.code;
  const message = e.body?.message ?? e.message;
  if (code && MESSAGES[code]) return MESSAGES[code];
  // unknown role names come back as "ROLE_NOT_FOUND: name" without a code
  const prefixed = Object.keys(MESSAGES).find((key) => message.startsWith(`${key}:`) || message === key);
  if (prefixed) return MESSAGES[prefixed];
  return message ? message.replace(/organizations?/gi, (w) => (w.toLowerCase().endsWith("s") ? "stores" : "store")) : "Something went wrong. Try again.";
}

/** Run a Better Auth API call; its errors become UserErrors (guarded() turns them into { ok: false }). */
export async function callAuth<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (isAuthApiError(e)) throw new UserError(authErrorMessage(e));
    throw e;
  }
}
