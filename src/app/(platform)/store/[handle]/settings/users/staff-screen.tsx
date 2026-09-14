"use client";

import { useRouter } from "next/navigation";
import { useId, useLayoutEffect, useState, useTransition } from "react";
import { MailPlus, MoreHorizontal, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/admin/page";
import { Field, StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import type { ActionResult } from "@/lib/action";
import { cn } from "@/lib/utils";
import { cancelInvitationAction, changeMemberRoleAction, inviteStaffAction, removeMemberAction, resendInvitationAction } from "./actions";

export type RoleOption = { value: string; label: string; description: string; custom: boolean; assignable: boolean };

export type MemberView = {
  id: string;
  name: string;
  email: string;
  role: string;
  roleLabel: string;
  isOwner: boolean;
  isYou: boolean;
  /** Pre-formatted on the server in the store's time zone. */
  lastLogin: string | null;
  lastLoginTitle: string | null;
  canChangeRole: boolean;
  canRemove: boolean;
};

export type InvitationView = { id: string; email: string; roleLabel: string; invitedBy: string; sent: string; expires: string; expired: boolean };

const SELECT_CLASS = "h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm disabled:opacity-60";
const UNEXPECTED = "Something went wrong. Try again.";

type Confirm = { kind: "remove"; member: MemberView } | { kind: "cancel"; invitation: InvitationView };

export function StaffScreen({
  handle,
  storeName,
  canManage,
  members,
  invitations,
  roles,
}: {
  handle: string;
  storeName: string;
  canManage: boolean;
  members: MemberView[];
  invitations: InvitationView[];
  roles: RoleOption[];
}) {
  const router = useRouter();
  const [inviting, setInviting] = useState(false);
  const [roleFor, setRoleFor] = useState<MemberView | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pending, start] = useTransition();

  // Next keeps visited routes mounted (hidden): close transient dialogs when this page is left
  useLayoutEffect(
    () => () => {
      setInviting(false);
      setRoleFor(null);
      setConfirmOpen(false);
    },
    [],
  );

  const run = <T,>(fn: () => Promise<ActionResult<T>>, onDone: (data: T) => void) =>
    start(async () => {
      let res: ActionResult<T>;
      try {
        res = await fn();
      } catch {
        toast.error(UNEXPECTED);
        return;
      }
      if (!res.ok) return void toast.error(res.error);
      onDone(res.data);
    });

  const askConfirm = (c: Confirm) => {
    setConfirm(c);
    setConfirmOpen(true);
  };

  const owners = members.filter((m) => m.isOwner);
  const staff = members.filter((m) => !m.isOwner);

  const memberList = (list: MemberView[], label: string) => (
    <ul aria-label={label} className="divide-y divide-[var(--p-border)] rounded-lg border border-[var(--p-border)]">
      {list.map((m) => (
        <MemberRow key={m.id} member={m} disabled={pending} onChangeRole={() => setRoleFor(m)} onRemove={() => askConfirm({ kind: "remove", member: m })} />
      ))}
    </ul>
  );

  return (
    <div className="space-y-4">
      <Card title={owners.length === 1 ? "Store owner" : "Store owners"}>{memberList(owners, "Store owners")}</Card>

      <Card
        title={`Staff (${staff.length})`}
        actions={
          canManage ? (
            <Button type="button" size="sm" onClick={() => setInviting(true)} disabled={pending}>
              <MailPlus aria-hidden /> Invite staff
            </Button>
          ) : undefined
        }
      >
        {staff.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-[var(--p-border-strong)] px-6 py-8 text-center">
            <span className="grid size-10 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
              <UserRound className="size-5 text-[var(--p-text-subdued)]" aria-hidden />
            </span>
            <p className="text-[13px] font-medium">No staff yet</p>
            <p className="max-w-sm text-xs text-[var(--p-text-subdued)]">Invite people to help you run {storeName}. You choose what each of them can see and do.</p>
          </div>
        ) : (
          memberList(staff, "Staff")
        )}
        {!canManage && <p className="mt-3 text-xs text-[var(--p-text-subdued)]">You can view staff, but only people with permission to manage staff can invite or change them.</p>}
      </Card>

      {invitations.length > 0 && (
        <Card title="Pending invitations">
          <ul aria-label="Pending invitations" className="divide-y divide-[var(--p-border)] rounded-lg border border-[var(--p-border)]">
            {invitations.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5 text-[13px]">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{i.email}</span>
                    {i.expired ? <StatusBadge tone="warning">Expired</StatusBadge> : <StatusBadge tone="info">Pending</StatusBadge>}
                  </div>
                  <p className="mt-0.5 text-xs text-[var(--p-text-subdued)]">
                    {i.roleLabel} · invited by {i.invitedBy} · {i.sent} · {i.expired ? "expired" : "expires"} {i.expires}
                  </p>
                </div>
                {canManage && (
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      aria-label={`Resend invitation to ${i.email}`}
                      onClick={() =>
                        run(
                          () => resendInvitationAction(handle, i.id),
                          () => {
                            toast.success(`Invitation sent again to ${i.email}`);
                            router.refresh();
                          },
                        )
                      }
                    >
                      Resend
                    </Button>
                    <Button type="button" variant="ghost" size="sm" disabled={pending} aria-label={`Cancel invitation to ${i.email}`} onClick={() => askConfirm({ kind: "cancel", invitation: i })}>
                      Cancel
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {inviting && (
        <InviteDialog
          handle={handle}
          storeName={storeName}
          roles={roles}
          onClose={() => setInviting(false)}
          onSent={(email) => {
            setInviting(false);
            toast.success(`Invitation sent to ${email}`);
            router.refresh();
          }}
        />
      )}

      {roleFor && (
        <ChangeRoleDialog
          handle={handle}
          member={roleFor}
          roles={roles}
          onClose={() => setRoleFor(null)}
          onSaved={(changed) => {
            setRoleFor(null);
            if (changed) toast.success(`Role updated for ${roleFor.name}`);
            router.refresh();
          }}
        />
      )}

      <AlertDialog open={confirmOpen} onOpenChange={(o) => !pending && setConfirmOpen(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.kind === "remove" ? (confirm.member.isYou ? `Leave ${storeName}?` : `Remove ${confirm.member.name}?`) : `Cancel the invitation to ${confirm?.invitation.email ?? ""}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.kind === "remove"
                ? confirm.member.isYou
                  ? "You'll lose access to this store right away. Someone with permission to manage staff can invite you again."
                  : `${confirm.member.name} loses access to ${storeName} right away. Their past activity stays in the store activity log.`
                : "The link in the invitation email stops working. You can invite them again later."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{confirm?.kind === "cancel" ? "Keep invitation" : "Cancel"}</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              className="bg-[var(--p-critical)]! text-white hover:bg-[var(--p-critical)]/90!"
              onClick={(e) => {
                e.preventDefault();
                if (!confirm) return;
                if (confirm.kind === "remove") {
                  const { member } = confirm;
                  run(
                    () => removeMemberAction(handle, member.id),
                    ({ removedSelf }) => {
                      setConfirmOpen(false);
                      if (removedSelf) {
                        toast.success(`You left ${storeName}`);
                        router.push("/stores");
                        return;
                      }
                      toast.success(`${member.name} was removed`);
                      router.refresh();
                    },
                  );
                } else {
                  const { invitation } = confirm;
                  run(
                    () => cancelInvitationAction(handle, invitation.id),
                    () => {
                      setConfirmOpen(false);
                      toast.success(`Invitation to ${invitation.email} cancelled`);
                      router.refresh();
                    },
                  );
                }
              }}
            >
              {confirm?.kind === "remove" ? (confirm.member.isYou ? "Leave store" : "Remove") : "Cancel invitation"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function initials(name: string) {
  return (
    name
      .split(/\s+/)
      .map((p) => p[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "?"
  );
}

function MemberRow({ member: m, disabled, onChangeRole, onRemove }: { member: MemberView; disabled: boolean; onChangeRole: () => void; onRemove: () => void }) {
  const hasActions = m.canChangeRole || m.canRemove;
  return (
    <li className="flex items-center gap-3 px-3 py-2.5 text-[13px]">
      <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-[var(--p-surface-selected)] text-[11px] font-semibold">
        {initials(m.name)}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{m.name}</span>
          {m.isYou && <StatusBadge>You</StatusBadge>}
        </div>
        <p className="truncate text-xs text-[var(--p-text-subdued)]">{m.email}</p>
      </div>
      <div className="hidden text-right text-xs text-[var(--p-text-subdued)] sm:block" title={m.lastLoginTitle ?? undefined}>
        {m.lastLogin ? `Last login ${m.lastLogin}` : "Hasn't logged in yet"}
      </div>
      <StatusBadge tone={m.isOwner ? "success" : "neutral"}>{m.roleLabel}</StatusBadge>
      {hasActions ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`More actions for ${m.name}`} disabled={disabled}>
              <MoreHorizontal aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            {m.canChangeRole && <DropdownMenuItem onClick={onChangeRole}>Change role</DropdownMenuItem>}
            {m.canChangeRole && m.canRemove && <DropdownMenuSeparator />}
            {m.canRemove && (
              <DropdownMenuItem variant="destructive" onClick={onRemove}>
                {m.isYou ? "Leave store" : "Remove from store"}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <span className="size-8" aria-hidden />
      )}
    </li>
  );
}

function RoleSelect({ id, value, onChange, roles, disabled, current }: { id: string; value: string; onChange: (v: string) => void; roles: RoleOption[]; disabled?: boolean; current?: string }) {
  const option = (r: RoleOption) => (
    <option key={r.value} value={r.value} disabled={!r.assignable && r.value !== current}>
      {r.label}
      {!r.assignable && r.value !== current ? " (needs more permissions than you have)" : ""}
    </option>
  );
  const custom = roles.filter((r) => r.custom);
  return (
    <select id={id} className={SELECT_CLASS} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      <optgroup label="Built-in roles">{roles.filter((r) => !r.custom).map(option)}</optgroup>
      {custom.length > 0 && <optgroup label="Custom roles">{custom.map(option)}</optgroup>}
    </select>
  );
}

function RoleDescription({ roles, value }: { roles: RoleOption[]; value: string }) {
  const role = roles.find((r) => r.value === value);
  return role ? <p className="text-xs text-[var(--p-text-subdued)]">{role.description}</p> : null;
}

/** Mounted fresh for every open, so the form always starts empty. */
function InviteDialog({ handle, storeName, roles, onClose, onSent }: { handle: string; storeName: string; roles: RoleOption[]; onClose: () => void; onSent: (email: string) => void }) {
  const uid = useId();
  const [email, setEmail] = useState("");
  const defaultRole = roles.find((r) => r.value === "staff" && r.assignable) ?? roles.find((r) => r.assignable);
  const [role, setRole] = useState(defaultRole?.value ?? "");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [sending, start] = useTransition();

  const send = () =>
    start(async () => {
      let res: Awaited<ReturnType<typeof inviteStaffAction>>;
      try {
        res = await inviteStaffAction(handle, { email, role });
      } catch {
        toast.error(UNEXPECTED);
        return;
      }
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        if (res.fieldErrors?.email) document.getElementById(`${uid}-email`)?.focus();
        return void toast.error(res.error);
      }
      onSent(email.trim().toLowerCase());
    });

  return (
    <Dialog open onOpenChange={(o) => !o && !sending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Invite staff</DialogTitle>
          <DialogDescription>They get an email with a link to join {storeName}. The invitation is valid for 48 hours.</DialogDescription>
        </DialogHeader>
        <form
          id={`${uid}-form`}
          className="space-y-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!sending) send();
          }}
        >
          <Field label="Email" htmlFor={`${uid}-email`} error={errors.email?.[0]}>
            <Input
              id={`${uid}-email`}
              type="email"
              autoComplete="off"
              value={email}
              aria-invalid={errors.email ? true : undefined}
              onChange={(e) => {
                setEmail(e.target.value);
                setErrors((x) => ({ ...x, email: [] }));
              }}
              placeholder="name@example.com"
            />
          </Field>
          <Field label="Role" htmlFor={`${uid}-role`} error={errors.role?.[0]}>
            <RoleSelect id={`${uid}-role`} value={role} onChange={setRole} roles={roles} />
            <RoleDescription roles={roles} value={role} />
          </Field>
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={sending}>
            Cancel
          </Button>
          <Button type="submit" form={`${uid}-form`} disabled={sending || !role}>
            {sending ? "Sending…" : "Send invite"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ChangeRoleDialog({ handle, member, roles, onClose, onSaved }: { handle: string; member: MemberView; roles: RoleOption[]; onClose: () => void; onSaved: (changed: boolean) => void }) {
  const uid = useId();
  const [role, setRole] = useState(member.role);
  const [saving, start] = useTransition();
  const known = roles.some((r) => r.value === member.role);

  const save = () =>
    start(async () => {
      let res: Awaited<ReturnType<typeof changeMemberRoleAction>>;
      try {
        res = await changeMemberRoleAction(handle, member.id, role);
      } catch {
        toast.error(UNEXPECTED);
        return;
      }
      if (!res.ok) return void toast.error(res.error);
      onSaved(res.data.changed);
    });

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Change role for {member.name}</DialogTitle>
          <DialogDescription>
            {member.email} · currently {member.roleLabel}. The new role applies from their next page view.
          </DialogDescription>
        </DialogHeader>
        <form
          id={`${uid}-form`}
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!saving) save();
          }}
        >
          <Field label="Role" htmlFor={`${uid}-role`}>
            <RoleSelect
              id={`${uid}-role`}
              value={role}
              onChange={setRole}
              roles={known ? roles : [{ value: member.role, label: member.roleLabel, description: "", custom: true, assignable: false }, ...roles]}
              current={member.role}
              disabled={saving}
            />
            <RoleDescription roles={roles} value={role} />
          </Field>
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form={`${uid}-form`} disabled={saving || role === member.role} className={cn(saving && "opacity-80")}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
