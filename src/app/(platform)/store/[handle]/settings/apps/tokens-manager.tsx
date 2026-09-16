"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { AlertTriangle, Check, Copy, KeyRound } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Field, StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { createTokenAction, revokeTokenAction, rotateTokenAction } from "./actions";

export type TokenKind = "ADMIN" | "STOREFRONT";

export type TokenView = {
  id: string;
  kind: TokenKind;
  name: string;
  masked: string;
  scopes: string[];
  scopeSummary: string;
  createdByName: string | null;
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  status: "ACTIVE" | "REVOKED" | "EXPIRED";
};

export type ScopeChoice = {
  resource: string;
  label: string;
  description: string;
  actions: { action: string; scope: string; label: string }[];
};

const KIND_TITLE: Record<TokenKind, string> = { ADMIN: "Admin API tokens", STOREFRONT: "Storefront API tokens" };
const KIND_NOUN: Record<TokenKind, string> = { ADMIN: "Admin API token", STOREFRONT: "Storefront API token" };

/** "4 minutes ago", down to the day; anything older is the date itself. */
function ago(iso: string | null): string {
  if (!iso) return "Never used";
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return "Just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  if (days <= 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  return new Date(iso).toLocaleDateString();
}

function statusBadge(status: TokenView["status"]) {
  if (status === "ACTIVE") return <StatusBadge tone="success">Active</StatusBadge>;
  if (status === "EXPIRED") return <StatusBadge tone="warning">Expired</StatusBadge>;
  return <StatusBadge>Revoked</StatusBadge>;
}

/**
 * Settings › Apps and API: the store's access tokens for the two HTTP APIs. A token's secret is
 * shown once, here, and never again — the database keeps only its hash, so there is nothing left
 * to reveal afterwards but the last four characters.
 */
export function TokensManager({
  handle,
  tokens,
  canWrite,
  grantable,
  choices,
  adminBaseUrl,
  storefrontBaseUrl,
  apiVersion,
}: {
  handle: string;
  tokens: TokenView[];
  canWrite: boolean;
  /** Scopes the signed-in member holds; anything else is disabled in the dialog. */
  grantable: string[];
  choices: ScopeChoice[];
  adminBaseUrl: string;
  storefrontBaseUrl: string;
  apiVersion: string;
}) {
  const router = useRouter();
  const [creating, setCreating] = useState<TokenKind | null>(null);
  const [name, setName] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [scopes, setScopes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{ token: string; row: TokenView } | null>(null);
  const [revoking, setRevoking] = useState<TokenView | null>(null);
  const [rotating, setRotating] = useState<TokenView | null>(null);
  const [busy, start] = useTransition();

  const run = (fn: () => Promise<void>) => start(async () => void (await fn()));

  const openCreate = (kind: TokenKind) => {
    setCreating(kind);
    setName("");
    setExpiresOn("");
    setScopes([]);
    setError(null);
  };

  const create = () =>
    run(async () => {
      if (!creating) return;
      const res = await createTokenAction(handle, { name, kind: creating, scopes: creating === "ADMIN" ? scopes : [], expiresOn: expiresOn || null });
      if (!res.ok) return setError(res.error);
      setCreating(null);
      setRevealed({ token: res.data.token, row: toView(res.data.row) });
      toast.success(`${KIND_NOUN[creating]} created`);
      router.refresh();
    });

  const rotate = () =>
    run(async () => {
      if (!rotating) return;
      const res = await rotateTokenAction(handle, rotating.id);
      if (!res.ok) return void toast.error(res.error);
      setRotating(null);
      setRevealed({ token: res.data.token, row: toView(res.data.row) });
      toast.success(`“${res.data.row.name}” rotated. The old token stopped working.`);
      router.refresh();
    });

  const revoke = () =>
    run(async () => {
      if (!revoking) return;
      const res = await revokeTokenAction(handle, revoking.id);
      if (!res.ok) return void toast.error(res.error);
      setRevoking(null);
      toast.success(`“${res.data.name}” revoked`);
      router.refresh();
    });

  const byKind = (kind: TokenKind) => tokens.filter((t) => t.kind === kind);

  return (
    <AdminPage title="Apps and API" subtitle="Tokens let your own code read and change this store over HTTP. Treat them like passwords.">
      <div className="space-y-4">
        {revealed && <RevealPanel token={revealed.token} row={revealed.row} onDone={() => setRevealed(null)} />}

        {(["ADMIN", "STOREFRONT"] as const).map((kind) => (
          <Card
            key={kind}
            title={KIND_TITLE[kind]}
            actions={
              canWrite ? (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => openCreate(kind)}>
                  Create {KIND_NOUN[kind]}
                </Button>
              ) : undefined
            }
          >
            <div className="space-y-3">
              <p className="text-[13px] text-[var(--p-text-subdued)]">
                {kind === "ADMIN"
                  ? "Read and change products, collections, customers, orders and stock. Keep an Admin token on your server, never in a browser."
                  : "Read the published catalog and build carts. A Storefront token is public: it belongs in client code, and can do nothing else."}
              </p>
              {byKind(kind).length === 0 ? (
                <EmptyState
                  heading={`No ${KIND_NOUN[kind]}s yet`}
                  image={
                    <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                      <KeyRound className="size-6 text-[var(--p-text-subdued)]" />
                    </span>
                  }
                >
                  Create one to call {kind === "ADMIN" ? adminBaseUrl : storefrontBaseUrl} from your own code.
                </EmptyState>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-[var(--p-border)]">
                  <table className="w-full text-[13px]" aria-label={KIND_TITLE[kind]}>
                    <thead className="text-left text-xs text-[var(--p-text-subdued)]">
                      <tr>
                        <th className="px-3 py-2 font-medium">Name</th>
                        <th className="px-3 py-2 font-medium">Token</th>
                        {kind === "ADMIN" && <th className="px-3 py-2 font-medium">Can do</th>}
                        <th className="px-3 py-2 font-medium">Created by</th>
                        <th className="px-3 py-2 font-medium">Last used</th>
                        <th className="px-3 py-2 font-medium">Status</th>
                        {canWrite && <th className="px-3 py-2" />}
                      </tr>
                    </thead>
                    <tbody>
                      {byKind(kind).map((token) => (
                        <tr key={token.id} className="border-t border-[var(--p-border)] align-top">
                          <td className="px-3 py-2 font-medium">{token.name}</td>
                          <td className="px-3 py-2 font-mono text-xs">{token.masked}</td>
                          {kind === "ADMIN" && <td className="px-3 py-2">{token.scopeSummary}</td>}
                          <td className="px-3 py-2">{token.createdByName ?? "Former staff"}</td>
                          <td className="px-3 py-2">{ago(token.lastUsedAt)}</td>
                          <td className="px-3 py-2">{statusBadge(token.status)}</td>
                          {canWrite && (
                            <td className="px-3 py-2 text-right whitespace-nowrap">
                              {token.status !== "REVOKED" && (
                                <>
                                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => setRotating(token)} aria-label={`Rotate ${token.name}`}>
                                    Rotate
                                  </Button>
                                  <Button variant="ghost" size="sm" className="text-[var(--p-critical)]" disabled={busy} onClick={() => setRevoking(token)} aria-label={`Revoke ${token.name}`}>
                                    Revoke
                                  </Button>
                                </>
                              )}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </Card>
        ))}

        <Card title="Endpoints">
          <dl className="grid gap-2 text-[13px] sm:grid-cols-[10rem_1fr]">
            <dt className="text-[var(--p-text-subdued)]">Admin API</dt>
            <dd className="font-mono text-xs break-all">{adminBaseUrl}</dd>
            <dt className="text-[var(--p-text-subdued)]">Storefront API</dt>
            <dd className="font-mono text-xs break-all">{storefrontBaseUrl}</dd>
            <dt className="text-[var(--p-text-subdued)]">Version</dt>
            <dd>{apiVersion}</dd>
            <dt className="text-[var(--p-text-subdued)]">Header</dt>
            <dd className="font-mono text-xs">Authorization: Bearer shca_…</dd>
          </dl>
          <p className="mt-3 text-[13px] text-[var(--p-text-subdued)]">
            The token decides which store answers, so these addresses work from any host — your Shopcraft subdomain, a connected domain, or the platform itself.
          </p>
        </Card>
      </div>

      <Dialog open={creating !== null} onOpenChange={(open) => !open && !busy && setCreating(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Create {creating ? KIND_NOUN[creating] : "token"}</DialogTitle>
            <DialogDescription>
              {creating === "STOREFRONT"
                ? "A Storefront token reads the published catalog and builds carts. It is public by design."
                : "Choose the smallest set of permissions your integration needs. A token that can manage something can also delete it."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <Field label="Token name" htmlFor="token-name" error={error}>
              <Input id="token-name" value={name} maxLength={60} autoFocus disabled={busy} placeholder="Warehouse sync" onChange={(e) => setName(e.target.value)} />
            </Field>
            {creating === "ADMIN" && (
              <fieldset className="space-y-3">
                <legend className="text-[13px] font-medium">Permissions</legend>
                {choices.map((choice) => (
                  <div key={choice.resource} className="rounded-lg border border-[var(--p-border)] px-3 py-2">
                    <p className="text-[13px] font-medium">{choice.label}</p>
                    <p className="text-xs text-[var(--p-text-subdued)]">{choice.description}</p>
                    <div className="mt-2 flex flex-wrap gap-4">
                      {choice.actions.map((action) => {
                        const allowed = grantable.includes(action.scope);
                        return (
                          <label key={action.scope} className="flex items-center gap-2 text-[13px]" title={allowed ? undefined : "You can't grant more than you have"}>
                            <Checkbox
                              checked={scopes.includes(action.scope)}
                              disabled={busy || !allowed}
                              aria-label={`${choice.label}: ${action.label}`}
                              onCheckedChange={(checked) => setScopes((current) => (checked ? [...current, action.scope] : current.filter((s) => s !== action.scope)))}
                            />
                            {action.label}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </fieldset>
            )}
            <Field label="Expires on" htmlFor="token-expires" help="Leave empty for a token that never expires.">
              <Input id="token-expires" type="date" value={expiresOn} disabled={busy} onChange={(e) => setExpiresOn(e.target.value)} />
            </Field>
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setCreating(null)}>
              Cancel
            </Button>
            <Button onClick={create} disabled={busy}>
              {busy ? "Creating…" : "Create token"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={rotating !== null} onOpenChange={(open) => !open && !busy && setRotating(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Rotate “{rotating?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              A new token is created with the same permissions and the old one stops working straight away. Anything still using it will start failing until you paste the new one in.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                rotate();
              }}
            >
              {busy ? "Rotating…" : "Rotate token"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={revoking !== null} onOpenChange={(open) => !open && !busy && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke “{revoking?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>Every call using it starts answering 401 immediately. This can&apos;t be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                revoke();
              }}
            >
              {busy ? "Revoking…" : "Revoke token"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminPage>
  );
}

/** The action returns Date objects; the table works in ISO strings. */
function toView(row: { id: string; kind: TokenKind; name: string; masked: string; scopes: string[]; scopeSummary: string; createdByName: string | null; status: TokenView["status"] }): TokenView {
  return { ...row, lastUsedAt: null, expiresAt: null, createdAt: new Date().toISOString() };
}

/** The one and only sight of the secret. */
function RevealPanel({ token, row, onDone }: { token: string; row: TokenView; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
      toast.success("Token copied");
    } catch {
      toast.error("The token couldn't be copied. Select it and copy it instead.");
    }
  };
  return (
    <Card title={`“${row.name}” is ready`}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--p-border)] bg-[var(--p-surface-secondary)] px-4 py-3">
          <output aria-label="New access token" className="flex-1 font-mono text-sm break-all select-all">
            {token}
          </output>
          <Button type="button" variant="outline" size="sm" onClick={copy}>
            {copied ? <Check aria-hidden /> : <Copy aria-hidden />} {copied ? "Copied" : "Copy token"}
          </Button>
        </div>
        <div role="alert" className="flex items-start gap-2 rounded-lg bg-[var(--p-warning-bg)] px-3 py-2 text-[13px] text-[#4f4700]">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>Copy it now. It won&apos;t be shown again: from here on this screen only shows its last four characters.</span>
        </div>
        <div className="flex justify-end">
          <Button type="button" variant="outline" size="sm" onClick={onDone}>
            Done
          </Button>
        </div>
      </div>
    </Card>
  );
}
