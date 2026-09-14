import "server-only";
import { headers } from "next/headers";
import { auth } from "@/server/auth";
import { db } from "@/server/db";
import { getSession } from "@/server/session";
import { UserError } from "@/lib/action";
import { callAuth } from "./auth-errors";
import { assertAssignableRole, recordStaffEvent, type StaffActor } from "./context";
import { rolesLabel } from "./roles";

export type PendingInvitationRow = {
  id: string;
  email: string;
  role: string;
  invitedBy: string;
  createdAt: Date;
  expiresAt: Date;
  expired: boolean;
};

/** Invitations still waiting for an answer (expired ones included, so they can be resent). */
export async function listPendingInvitations(organizationId: string, now: Date): Promise<PendingInvitationRow[]> {
  const rows = await db.invitation.findMany({
    where: { organizationId, status: "pending" },
    include: { user: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });
  return rows.map((i) => ({
    id: i.id,
    email: i.email,
    role: i.role ?? "",
    invitedBy: i.user.name,
    createdAt: i.createdAt,
    expiresAt: i.expiresAt,
    expired: i.expiresAt <= now,
  }));
}

/** Invite someone by email; Better Auth stores the invitation and sends the email (link: /accept-invitation/{id}). */
export async function inviteStaff(actor: StaffActor, input: { email: string; role: string }): Promise<{ id: string }> {
  const email = input.email.trim().toLowerCase();
  await assertAssignableRole(actor, input.role);
  const existing = await db.member.findFirst({ where: { organizationId: actor.organizationId, user: { email } }, select: { id: true } });
  if (existing) throw new UserError("That person is already a staff member of this store.");

  const invitation = await callAuth(async () =>
    auth.api.createInvitation({
      headers: await headers(),
      body: { email, role: input.role, organizationId: actor.organizationId },
    }),
  );
  await recordStaffEvent(actor, "staff_invited", `${actor.name} invited ${email} as ${rolesLabel(input.role)}`);
  return { id: invitation.id };
}

async function findPendingInvitation(organizationId: string, invitationId: string) {
  const invitation = await db.invitation.findFirst({ where: { id: invitationId, organizationId, status: "pending" } });
  if (!invitation) throw new UserError("This invitation is no longer pending. Reload the page to see the latest list.");
  return invitation;
}

/**
 * Send the invitation email again. A live invitation keeps its link and gets a fresh expiry; an
 * expired one is cancelled and replaced by a new invitation (new link) with the same role.
 */
export async function resendInvitation(actor: StaffActor, invitationId: string): Promise<{ id: string }> {
  const invitation = await findPendingInvitation(actor.organizationId, invitationId);
  const role = invitation.role ?? "";
  await assertAssignableRole(actor, role);
  const requestHeaders = await headers();
  const expired = invitation.expiresAt <= new Date();
  if (expired) {
    await callAuth(() => auth.api.cancelInvitation({ headers: requestHeaders, body: { invitationId: invitation.id } }));
  }
  const sent = await callAuth(() =>
    auth.api.createInvitation({
      headers: requestHeaders,
      body: { email: invitation.email, role, organizationId: actor.organizationId, resend: !expired },
    }),
  );
  await recordStaffEvent(actor, "staff_invitation_resent", `${actor.name} resent the invitation to ${invitation.email}`);
  return { id: sent.id };
}

export async function cancelInvitation(actor: StaffActor, invitationId: string): Promise<void> {
  const invitation = await findPendingInvitation(actor.organizationId, invitationId);
  await callAuth(async () => auth.api.cancelInvitation({ headers: await headers(), body: { invitationId: invitation.id } }));
  await recordStaffEvent(actor, "staff_invitation_cancelled", `${actor.name} cancelled the invitation to ${invitation.email}`);
}

// ───────────── the invitee's side ─────────────

export type InvitationStatus = "pending" | "accepted" | "rejected" | "canceled" | "expired";

export type InvitationDetails = {
  id: string;
  email: string;
  role: string;
  status: InvitationStatus;
  expiresAt: Date;
  storeName: string;
  handle: string;
  organizationId: string;
  inviterName: string;
  /** An account already exists for the invited email (offer log in instead of sign up). */
  hasAccount: boolean;
};

/**
 * What the invitation page shows. The id is the unguessable token from the email, so the
 * store, role and invited address are shown to whoever holds the link, like the email itself.
 */
export async function getInvitationDetails(invitationId: string, now: Date): Promise<InvitationDetails | null> {
  const invitation = await db.invitation.findUnique({
    where: { id: invitationId },
    include: { organization: { select: { id: true, name: true, slug: true, store: { select: { name: true } } } }, user: { select: { name: true } } },
  });
  if (!invitation) return null;
  const known = ["pending", "accepted", "rejected", "canceled"] as const;
  const stored = known.find((s) => s === invitation.status) ?? "canceled";
  const status: InvitationStatus = stored === "pending" && invitation.expiresAt <= now ? "expired" : stored;
  const account = await db.user.findUnique({ where: { email: invitation.email.toLowerCase() }, select: { id: true } });
  return {
    id: invitation.id,
    email: invitation.email,
    role: invitation.role ?? "",
    status,
    expiresAt: invitation.expiresAt,
    storeName: invitation.organization.store?.name ?? invitation.organization.name,
    handle: invitation.organization.slug,
    organizationId: invitation.organization.id,
    inviterName: invitation.user.name,
    hasAccount: Boolean(account),
  };
}

export async function isStoreMember(organizationId: string, userId: string): Promise<boolean> {
  return Boolean(await db.member.findFirst({ where: { organizationId, userId }, select: { id: true } }));
}

async function invitee() {
  const session = await getSession();
  if (!session) throw new UserError("Log in with the invited email address to answer this invitation.");
  return session;
}

/** Accept as the signed-in user (Better Auth checks the invited email matches the account). */
export async function acceptInvitation(invitationId: string): Promise<{ handle: string }> {
  const session = await invitee();
  const result = await callAuth(async () => auth.api.acceptInvitation({ headers: await headers(), body: { invitationId } }));
  if (!result) throw new UserError("This invitation is no longer valid.");
  const { member, invitation } = result;
  const organization = await db.organization.findUnique({ where: { id: invitation.organizationId }, select: { slug: true, store: { select: { id: true } } } });
  if (!organization?.store) throw new UserError("This store no longer exists.");
  const storeId = organization.store.id;
  const [firstName, ...rest] = session.user.name.trim().split(/\s+/);
  await db.staffMemberProfile.upsert({
    where: { memberId: member.id },
    create: { storeId, memberId: member.id, firstName: firstName || null, lastName: rest.join(" ") || null, lastSeenAt: new Date() },
    update: { lastSeenAt: new Date() },
  });
  await recordStaffEvent({ storeId, userId: session.user.id }, "staff_joined", `${session.user.name} (${session.user.email}) joined the store as ${rolesLabel(member.role)}`);
  return { handle: organization.slug };
}

export async function declineInvitation(invitationId: string): Promise<void> {
  const session = await invitee();
  const invitation = await db.invitation.findUnique({ where: { id: invitationId }, select: { organization: { select: { store: { select: { id: true } } } } } });
  await callAuth(async () => auth.api.rejectInvitation({ headers: await headers(), body: { invitationId } }));
  const storeId = invitation?.organization.store?.id;
  if (storeId) await recordStaffEvent({ storeId, userId: session.user.id }, "staff_invitation_declined", `${session.user.name} (${session.user.email}) declined the invitation`);
}
