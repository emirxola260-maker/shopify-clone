"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ExternalLink, Globe } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Field, StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { addDomainAction, removeDomainAction, setPrimaryDomainAction, setRedirectToPrimaryAction, verifyDomainAction } from "./actions";

export type DomainRow = {
  id: string;
  host: string;
  isPrimary: boolean;
  redirectToPrimary: boolean;
  status: "PENDING" | "VERIFIED" | "FAILED";
  records: { type: string; name: string; value: string; purpose: string }[];
};

/** Settings › Domains: connect a domain, prove it's yours, and choose the address customers see. */
export function DomainsManager({ handle, domains, subdomain, canWrite }: { handle: string; domains: DomainRow[]; subdomain: string; canWrite: boolean }) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [host, setHost] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [removing, setRemoving] = useState<DomainRow | null>(null);
  const [busy, start] = useTransition();
  const primary = domains.find((d) => d.isPrimary);

  const run = (fn: () => Promise<void>) => start(async () => void (await fn()));

  const add = () =>
    run(async () => {
      const res = await addDomainAction(handle, host);
      if (!res.ok) return setError(res.error);
      toast.success(`${res.data.host} connected. Add the DNS records, then verify.`);
      setAdding(false);
      setHost("");
      setError(null);
      router.refresh();
    });

  const verify = (domain: DomainRow) =>
    run(async () => {
      const res = await verifyDomainAction(handle, domain.id);
      if (!res.ok) return void toast.error(res.error);
      setNotes((n) => ({ ...n, [domain.id]: res.data.note ?? "" }));
      if (res.data.verified) toast.success(`${domain.host} is verified`);
      else toast.error(res.data.note ?? "That domain isn't ready yet");
      router.refresh();
    });

  const makePrimary = (domain: DomainRow) =>
    run(async () => {
      const res = await setPrimaryDomainAction(handle, domain.id);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`${domain.host} is now your primary domain`);
      router.refresh();
    });

  const toggleRedirect = (domain: DomainRow, value: boolean) =>
    run(async () => {
      const res = await setRedirectToPrimaryAction(handle, domain.id, value);
      if (!res.ok) return void toast.error(res.error);
      router.refresh();
    });

  const remove = () =>
    run(async () => {
      if (!removing) return;
      const res = await removeDomainAction(handle, removing.id);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`${res.data.host} removed`);
      setRemoving(null);
      router.refresh();
    });

  const connect = (
    <Button onClick={() => setAdding(true)} disabled={busy}>
      Connect existing domain
    </Button>
  );

  return (
    <AdminPage title="Domains" subtitle="Your store answers on its Shopcraft address; connect your own to use it instead." actions={canWrite && domains.length > 0 ? connect : undefined}>
      <div className="space-y-4">
        <Card title="Shopcraft domain">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[13px]">
              <a href={`http://${subdomain}`} target="_blank" rel="noreferrer" className="text-[var(--p-link)] hover:underline">
                {subdomain} <ExternalLink className="inline size-3.5" aria-hidden />
              </a>
              <span className="block text-[var(--p-text-subdued)]">
                {primary ? `Sends visitors to ${primary.host}.` : "This address always works, and can't be removed."}
              </span>
            </p>
            {!primary && <StatusBadge tone="success">Primary</StatusBadge>}
          </div>
        </Card>

        {domains.length === 0 ? (
          <Card padded={false}>
            <EmptyState
              heading="No domains connected"
              image={
                <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                  <Globe className="size-6 text-[var(--p-text-subdued)]" />
                </span>
              }
              action={canWrite ? connect : undefined}
            >
              Buy a domain from any registrar, then connect it here and point its DNS at your store.
            </EmptyState>
          </Card>
        ) : (
          domains.map((domain) => (
            <Card key={domain.id} title={domain.host}>
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  {domain.status === "VERIFIED" ? <StatusBadge tone="success">Connected</StatusBadge> : domain.status === "FAILED" ? <StatusBadge tone="warning">Not connected yet</StatusBadge> : <StatusBadge>Waiting for DNS</StatusBadge>}
                  {domain.isPrimary && <StatusBadge tone="info">Primary</StatusBadge>}
                  {domain.status === "VERIFIED" && (
                    <a href={`http://${domain.host}`} target="_blank" rel="noreferrer" className="text-[13px] text-[var(--p-link)] hover:underline">
                      Open <ExternalLink className="inline size-3.5" aria-hidden />
                    </a>
                  )}
                  {canWrite && (
                    <span className="ml-auto flex flex-wrap gap-2">
                      <Button variant="outline" size="sm" disabled={busy} onClick={() => verify(domain)}>
                        {domain.status === "VERIFIED" ? "Check again" : "Verify connection"}
                      </Button>
                      {domain.status === "VERIFIED" && !domain.isPrimary && (
                        <Button variant="outline" size="sm" disabled={busy} onClick={() => makePrimary(domain)}>
                          Make primary
                        </Button>
                      )}
                      <Button variant="ghost" size="sm" className="text-[var(--p-critical)]" disabled={busy} onClick={() => setRemoving(domain)}>
                        Remove
                      </Button>
                    </span>
                  )}
                </div>

                {notes[domain.id] && <p className="text-[13px] text-[var(--p-text-subdued)]">{notes[domain.id]}</p>}

                {domain.status === "VERIFIED" ? (
                  <label className="flex items-center gap-2 text-[13px]">
                    <Switch checked={domain.redirectToPrimary} disabled={!canWrite || busy} onCheckedChange={(v) => toggleRedirect(domain, v)} aria-label={`Redirect ${domain.host} to the primary domain`} />
                    {domain.isPrimary ? "Send every other address here" : `Redirect to ${primary?.host ?? "the primary domain"}`}
                  </label>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-[var(--p-border)]">
                    <table className="w-full text-[13px]" aria-label={`DNS records for ${domain.host}`}>
                      <thead className="text-left text-xs text-[var(--p-text-subdued)]">
                        <tr>
                          <th className="px-3 py-2 font-medium">Type</th>
                          <th className="px-3 py-2 font-medium">Name</th>
                          <th className="px-3 py-2 font-medium">Value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {domain.records.map((record) => (
                          <tr key={record.type} className="border-t border-[var(--p-border)] align-top">
                            <td className="px-3 py-2 font-medium">{record.type}</td>
                            <td className="px-3 py-2 font-mono text-xs break-all">{record.name}</td>
                            <td className="px-3 py-2 font-mono text-xs break-all">
                              {record.value}
                              <span className="block font-sans text-[var(--p-text-subdued)]">{record.purpose}</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </Card>
          ))
        )}
      </div>

      <Dialog
        open={adding}
        onOpenChange={(o) => {
          if (o || busy) return;
          setAdding(false);
          setError(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Connect existing domain</DialogTitle>
            <DialogDescription>Enter the domain you own. We&apos;ll show you the DNS records to add.</DialogDescription>
          </DialogHeader>
          <Field label="Domain" error={error}>
            <Input value={host} aria-label="Domain" placeholder="shop.example.com" autoFocus maxLength={253} disabled={busy} onChange={(e) => setHost(e.target.value)} />
          </Field>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setAdding(false);
                setError(null);
              }}
            >
              Cancel
            </Button>
            <Button onClick={add} disabled={busy}>
              {busy ? "Connecting…" : "Next"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={removing !== null} onOpenChange={(o) => !o && !busy && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.host}?</AlertDialogTitle>
            <AlertDialogDescription>
              Your store stops answering on it. {removing?.isPrimary ? `Visitors go back to ${subdomain}.` : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                remove();
              }}
            >
              {busy ? "Removing…" : "Remove"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminPage>
  );
}
