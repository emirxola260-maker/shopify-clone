"use client";

import { useRouter } from "next/navigation";
import { useId, useLayoutEffect, useState, useTransition } from "react";
import { MoreHorizontal, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/admin/page";
import { Field, StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ACTION_LABELS, ROLE_NAME_MAX, summarizeMatrix, type PermissionMatrix, type ResourceAction, type StaffResource } from "@/server/modules/staff/roles";
import { createRoleAction, deleteRoleAction, updateRoleAction } from "./actions";

export type ResourceView = { key: StaffResource; label: string; description: string; actions: ResourceAction[] };
export type BuiltInRoleView = { name: string; label: string; description: string; permissions: PermissionMatrix };
export type CustomRoleView = { id: string; label: string; permissions: PermissionMatrix; memberCount: number; pendingInvitationCount: number };

type Editing = { id: string | null; name: string; permissions: PermissionMatrix };

const UNEXPECTED = "Something went wrong. Try again.";

function actionsText(matrix: PermissionMatrix, resource: StaffResource) {
  const actions = matrix[resource] ?? [];
  return actions.length ? actions.map((a) => ACTION_LABELS[a]).join(", ") : "—";
}

function usage(role: CustomRoleView) {
  const parts = [`${role.memberCount} staff`];
  if (role.pendingInvitationCount) parts.push(`${role.pendingInvitationCount} pending invitation${role.pendingInvitationCount === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

export function RolesScreen({
  handle,
  canManage,
  grantable,
  resources,
  builtIns,
  roles,
}: {
  handle: string;
  canManage: boolean;
  /** Permissions this member may put in a role; null = anything (store owners). */
  grantable: PermissionMatrix | null;
  resources: ResourceView[];
  builtIns: BuiltInRoleView[];
  roles: CustomRoleView[];
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [deleting, setDeleting] = useState<CustomRoleView | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [pending, start] = useTransition();

  // Next keeps visited routes mounted (hidden): close transient dialogs when this page is left
  useLayoutEffect(
    () => () => {
      setEditing(null);
      setDeleteOpen(false);
    },
    [],
  );

  const inUse = deleting ? deleting.memberCount + deleting.pendingInvitationCount > 0 : false;

  return (
    <div className="space-y-4">
      <Card
        title="Custom roles"
        actions={
          canManage ? (
            <Button type="button" size="sm" disabled={pending} onClick={() => setEditing({ id: null, name: "", permissions: {} })}>
              Create role
            </Button>
          ) : undefined
        }
      >
        {roles.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-[var(--p-border-strong)] px-6 py-8 text-center">
            <span className="grid size-10 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
              <ShieldCheck className="size-5 text-[var(--p-text-subdued)]" aria-hidden />
            </span>
            <p className="text-[13px] font-medium">No custom roles yet</p>
            <p className="max-w-sm text-xs text-[var(--p-text-subdued)]">Create a role when the built-in ones don&apos;t fit, for example someone who only looks after your products.</p>
          </div>
        ) : (
          <ul aria-label="Custom roles" className="divide-y divide-[var(--p-border)] rounded-lg border border-[var(--p-border)]">
            {roles.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-3 py-2.5 text-[13px]">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{r.label}</span>
                    <StatusBadge>{usage(r)}</StatusBadge>
                  </div>
                  <p className="mt-0.5 text-xs text-[var(--p-text-subdued)]">{summarizeMatrix(r.permissions)}</p>
                </div>
                {canManage && (
                  <>
                    <Button type="button" variant="outline" size="sm" disabled={pending} aria-label={`Edit ${r.label}`} onClick={() => setEditing({ id: r.id, name: r.label, permissions: r.permissions })}>
                      Edit
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`More actions for ${r.label}`} disabled={pending}>
                          <MoreHorizontal aria-hidden />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-40">
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() => {
                            setDeleting(r);
                            setDeleteOpen(true);
                          }}
                        >
                          Delete role
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Built-in roles" padded={false}>
        <p className="px-4 pb-3 text-xs text-[var(--p-text-subdued)]">Every store has these roles. They can&apos;t be changed.</p>
        <div className="overflow-x-auto border-t border-[var(--p-border)]">
          <table className="w-full text-[13px]" aria-label="Built-in role permissions">
            <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
              <tr>
                <th className="px-4 py-2 font-medium">Area</th>
                {builtIns.map((r) => (
                  <th key={r.name} className="px-3 py-2 font-medium" title={r.description}>
                    {r.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {resources.map((res) => (
                <tr key={res.key} className="border-t border-[var(--p-border)]">
                  <th scope="row" className="px-4 py-2 text-left font-medium">
                    {res.label}
                  </th>
                  {builtIns.map((r) => (
                    <td key={r.name} className="px-3 py-2 text-[var(--p-text-subdued)]">
                      {actionsText(r.permissions, res.key)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <dl className="grid gap-2 border-t border-[var(--p-border)] px-4 py-3 text-xs sm:grid-cols-2">
          {builtIns.map((r) => (
            <div key={r.name}>
              <dt className="font-medium">{r.label}</dt>
              <dd className="text-[var(--p-text-subdued)]">{r.description}</dd>
            </div>
          ))}
        </dl>
      </Card>

      {editing && (
        <RoleDialog
          handle={handle}
          target={editing}
          resources={resources}
          grantable={grantable}
          onClose={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            toast.success(message);
            router.refresh();
          }}
        />
      )}

      <AlertDialog open={deleteOpen} onOpenChange={(o) => !pending && setDeleteOpen(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.label ?? "role"}?</AlertDialogTitle>
            <AlertDialogDescription>
              {inUse
                ? `This role is still used (${deleting ? usage(deleting) : ""}). Give those people a different role, or cancel their invitations, before deleting it.`
                : "Nobody can be given this role anymore. This can't be undone."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending || inUse}
              className="bg-[var(--p-critical)]! text-white hover:bg-[var(--p-critical)]/90!"
              onClick={(e) => {
                e.preventDefault();
                if (!deleting) return;
                const role = deleting;
                start(async () => {
                  let res: Awaited<ReturnType<typeof deleteRoleAction>>;
                  try {
                    res = await deleteRoleAction(handle, role.id);
                  } catch {
                    toast.error(UNEXPECTED);
                    return;
                  }
                  if (!res.ok) return void toast.error(res.error);
                  setDeleteOpen(false);
                  toast.success(`${role.label} role deleted`);
                  router.refresh();
                });
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** Create/edit dialog with the permission matrix; mounted fresh for every open. */
function RoleDialog({
  handle,
  target,
  resources,
  grantable,
  onClose,
  onSaved,
}: {
  handle: string;
  target: Editing;
  resources: ResourceView[];
  grantable: PermissionMatrix | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const uid = useId();
  const [name, setName] = useState(target.name);
  const [permissions, setPermissions] = useState<PermissionMatrix>(target.permissions);
  const [nameError, setNameError] = useState<string | null>(null);
  const [saving, start] = useTransition();

  const has = (r: StaffResource, a: ResourceAction) => permissions[r]?.includes(a) ?? false;
  const mayGrant = (r: StaffResource, a: ResourceAction) => grantable === null || (grantable[r]?.includes(a) ?? false);
  const toggle = (r: StaffResource, a: ResourceAction, on: boolean) =>
    setPermissions((p) => {
      const current = new Set(p[r] ?? []);
      if (on) {
        current.add(a);
        // managing (or refunding) needs viewing
        if (a !== "read") current.add("read");
      } else if (a === "read") {
        current.clear();
      } else {
        current.delete(a);
      }
      const next = { ...p };
      const actions = resources.find((x) => x.key === r)!.actions.filter((x) => current.has(x));
      if (actions.length) next[r] = actions;
      else delete next[r];
      return next;
    });

  const save = () =>
    start(async () => {
      const input = { name, permissions };
      let res: Awaited<ReturnType<typeof createRoleAction>> | Awaited<ReturnType<typeof updateRoleAction>>;
      try {
        res = target.id ? await updateRoleAction(handle, target.id, input) : await createRoleAction(handle, input);
      } catch {
        toast.error(UNEXPECTED);
        return;
      }
      if (!res.ok) {
        setNameError(res.fieldErrors?.name?.[0] ?? null);
        return void toast.error(res.error);
      }
      onSaved(target.id ? "Role saved" : "Role created");
    });

  const allColumns: ResourceAction[] = ["read", "write", "refund"];

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{target.id ? `Edit ${target.name}` : "Create role"}</DialogTitle>
          <DialogDescription>Choose what people with this role can view and manage. Changes apply to everyone with the role right away.</DialogDescription>
        </DialogHeader>
        <form
          id={`${uid}-form`}
          className="space-y-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!saving) save();
          }}
        >
          <Field label="Role name" htmlFor={`${uid}-name`} error={nameError} help="For example: Catalog editor, Fulfillment, Support">
            <Input
              id={`${uid}-name`}
              value={name}
              maxLength={ROLE_NAME_MAX}
              autoComplete="off"
              aria-invalid={nameError ? true : undefined}
              onChange={(e) => {
                setName(e.target.value);
                setNameError(null);
              }}
            />
          </Field>
          <div className="max-h-[50vh] overflow-auto rounded-lg border border-[var(--p-border)]">
            <table className="w-full text-[13px]" aria-label="Permissions">
              <thead className="sticky top-0 bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
                <tr>
                  <th className="px-3 py-2 font-medium">Area</th>
                  {allColumns.map((a) => (
                    <th key={a} className="w-20 px-3 py-2 text-center font-medium">
                      {ACTION_LABELS[a]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {resources.map((res) => (
                  <tr key={res.key} className="border-t border-[var(--p-border)]">
                    <th scope="row" className="px-3 py-2 text-left font-normal">
                      <span className="block font-medium">{res.label}</span>
                      <span className="block text-xs text-[var(--p-text-subdued)]">{res.description}</span>
                    </th>
                    {allColumns.map((a) => (
                      <td key={a} className="px-3 py-2 text-center">
                        {res.actions.includes(a) ? (
                          <Checkbox
                            aria-label={`${res.label}: ${ACTION_LABELS[a]}`}
                            checked={has(res.key, a)}
                            disabled={saving || (!mayGrant(res.key, a) && !has(res.key, a))}
                            title={mayGrant(res.key, a) ? undefined : "You can only grant permissions you have yourself"}
                            onCheckedChange={(c) => toggle(res.key, a, c === true)}
                          />
                        ) : (
                          <span className="text-[var(--p-text-subdued)]" aria-hidden>
                            —
                          </span>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form={`${uid}-form`} disabled={saving}>
            {saving ? "Saving…" : target.id ? "Save" : "Create role"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
