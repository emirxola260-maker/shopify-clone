import Link from "next/link";
import { getSession } from "@/server/session";
import { getInvitationDetails, isStoreMember, type InvitationDetails } from "@/server/modules/staff";
import { rolesLabel } from "@/server/modules/staff/roles";
import { AuthCard } from "@/components/platform/auth-card";
import { GoogleSignInButton, OrDivider } from "@/components/platform/google-sign-in-button";
import { Button } from "@/components/ui/button";
import { CardSkeleton, suspended } from "@/components/suspended";
import { googleSignInEnabled } from "@/lib/google-sign-in";
import { AcceptInvitation, InviteSignupForm, SwitchAccountButton } from "./invitation-actions";

export const metadata = { title: "Join store" };

const loginHref = (next: string) => `/login?next=${encodeURIComponent(next)}`;

export default suspended(async function AcceptInvitationPage({ params }: PageProps<"/accept-invitation/[id]">) {
  const { id } = await params;
  const session = await getSession();
  // request-time: the session read above already made this render dynamic
  const invitation = await getInvitationDetails(id, new Date());
  const self = `/accept-invitation/${encodeURIComponent(id)}`;

  if (!invitation) {
    return (
      <AuthCard title="Invitation not found" subtitle="The link may be incomplete, or the invitation was removed.">
        <p className="text-sm text-[var(--p-text-subdued)]">Ask the person who invited you to send a new invitation.</p>
        <Footer signedIn={Boolean(session)} />
      </AuthCard>
    );
  }

  const role = rolesLabel(invitation.role);
  const member = session ? await isStoreMember(invitation.organizationId, session.user.id) : false;

  if (invitation.status !== "pending") return <ClosedInvitation invitation={invitation} member={member} signedIn={Boolean(session)} />;

  if (!session) {
    return (
      <AuthCard title={`Join ${invitation.storeName}`} subtitle={`${invitation.inviterName} invited you to join as ${role}.`}>
        <p className="mb-4 rounded-lg bg-[var(--p-surface-secondary)] px-3 py-2 text-[13px]">
          Invitation for <span className="font-medium">{invitation.email}</span>
        </p>
        {invitation.hasAccount ? (
          <div className="space-y-3">
            <p className="text-sm text-[var(--p-text-subdued)]">You already have an account with this email. Log in to accept the invitation.</p>
            <Button asChild className="w-full">
              <Link href={loginHref(self)}>Log in to accept</Link>
            </Button>
          </div>
        ) : (
          <>
            <p className="mb-3 text-sm text-[var(--p-text-subdued)]">Create your account to accept. You&apos;ll use it to log in to {invitation.storeName}.</p>
            {/* Google comes back here, where Accept only appears for a session whose address is the
                invitation's; a different Google address gets "for someone else" (or, while sign-ups
                are invite only, no account at all). The hint preselects the invited address. */}
            {googleSignInEnabled(process.env) && (
              <>
                <GoogleSignInButton next={self} loginHint={invitation.email} />
                <OrDivider />
              </>
            )}
            <InviteSignupForm email={invitation.email} />
            <p className="mt-6 text-center text-sm text-[var(--p-text-subdued)]">
              Already have an account?{" "}
              <Link href={loginHref(self)} className="text-[var(--p-link)] hover:underline">
                Log in
              </Link>
            </p>
          </>
        )}
      </AuthCard>
    );
  }

  if (session.user.email.toLowerCase() !== invitation.email.toLowerCase()) {
    return (
      <AuthCard title="This invitation is for someone else" subtitle={`It was sent to ${invitation.email}.`}>
        <p className="text-sm text-[var(--p-text-subdued)]">
          You&apos;re logged in as <span className="font-medium text-[var(--p-text)]">{session.user.email}</span>. Log out to accept it as {invitation.email}: you&apos;ll come
          straight back to this invitation.
        </p>
        <div className="mt-4 space-y-2">
          <SwitchAccountButton />
          <Button asChild variant="ghost" className="w-full">
            <Link href="/stores">Go to your stores</Link>
          </Button>
        </div>
      </AuthCard>
    );
  }

  if (member) {
    return (
      <AuthCard title={`You're already on ${invitation.storeName}`} subtitle="Your account is already a member of this store.">
        <Button asChild className="w-full">
          <Link href={`/store/${invitation.handle}`}>Open {invitation.storeName}</Link>
        </Button>
      </AuthCard>
    );
  }

  return (
    <AuthCard title={`Join ${invitation.storeName}`} subtitle={`${invitation.inviterName} invited you to help run this store.`}>
      <dl className="mb-5 divide-y divide-[var(--p-border)] rounded-lg border border-[var(--p-border)] text-[13px]">
        <div className="flex justify-between gap-3 px-3 py-2">
          <dt className="text-[var(--p-text-subdued)]">Store</dt>
          <dd className="font-medium">{invitation.storeName}</dd>
        </div>
        <div className="flex justify-between gap-3 px-3 py-2">
          <dt className="text-[var(--p-text-subdued)]">Role</dt>
          <dd className="font-medium">{role}</dd>
        </div>
        <div className="flex justify-between gap-3 px-3 py-2">
          <dt className="text-[var(--p-text-subdued)]">Account</dt>
          <dd className="truncate font-medium">{session.user.email}</dd>
        </div>
      </dl>
      <AcceptInvitation invitationId={invitation.id} storeName={invitation.storeName} />
    </AuthCard>
  );
}, <CardSkeleton />);

function ClosedInvitation({ invitation, member, signedIn }: { invitation: InvitationDetails; member: boolean; signedIn: boolean }) {
  const copy: Record<Exclude<InvitationDetails["status"], "pending">, { title: string; body: string }> = {
    accepted: { title: "Invitation already accepted", body: `This invitation to ${invitation.storeName} has already been used.` },
    canceled: { title: "Invitation cancelled", body: `This invitation to ${invitation.storeName} was cancelled. Ask ${invitation.inviterName} to send a new one if you still need access.` },
    rejected: { title: "Invitation declined", body: `This invitation to ${invitation.storeName} was declined. Ask ${invitation.inviterName} to invite you again if that was a mistake.` },
    expired: { title: "Invitation expired", body: `Invitations are valid for 48 hours. Ask ${invitation.inviterName} to send you a new invitation to ${invitation.storeName}.` },
  };
  const { title, body } = copy[invitation.status as Exclude<InvitationDetails["status"], "pending">];
  return (
    <AuthCard title={title}>
      <p className="text-sm text-[var(--p-text-subdued)]">{body}</p>
      {member ? (
        <Button asChild className="mt-4 w-full">
          <Link href={`/store/${invitation.handle}`}>Open {invitation.storeName}</Link>
        </Button>
      ) : (
        <Footer signedIn={signedIn} />
      )}
    </AuthCard>
  );
}

function Footer({ signedIn }: { signedIn: boolean }) {
  return (
    <p className="mt-6 text-center text-sm">
      {signedIn ? (
        <Link href="/stores" className="text-[var(--p-link)] hover:underline">
          Go to your stores
        </Link>
      ) : (
        <Link href="/login" className="text-[var(--p-link)] hover:underline">
          Log in
        </Link>
      )}
    </p>
  );
}
