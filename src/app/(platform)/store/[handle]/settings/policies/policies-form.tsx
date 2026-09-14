"use client";

import { useState, useTransition } from "react";
import { ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { SaveBar } from "@/components/admin/save-bar";
import { RichTextEditor } from "@/components/admin/rich-text-editor";
import { Button } from "@/components/ui/button";
import { savePoliciesAction } from "./actions";
import { POLICY_INFO, type PolicyType } from "./policy-types";

type Policy = { type: PolicyType; title: string; body: string; url: string; template: string };

export function PoliciesForm({ handle, initial, canEdit }: { handle: string; initial: Policy[]; canEdit: boolean }) {
  const [policies, setPolicies] = useState(initial);
  const [baseline, setBaseline] = useState(initial);
  const [saving, start] = useTransition();
  const bodies = (list: Policy[]) => JSON.stringify(list.map((p) => [p.type, p.body]));
  const dirty = bodies(policies) !== bodies(baseline);
  const setBody = (type: PolicyType, body: string) => setPolicies((list) => list.map((p) => (p.type === type ? { ...p, body } : p)));

  const save = () =>
    start(async () => {
      const res = await savePoliciesAction(handle, { policies: policies.map(({ type, title, body }) => ({ type, title, body })) });
      if (!res.ok) return void toast.error(res.error);
      // the server sanitizes: show what was actually stored
      const stored = policies.map((p) => ({ ...p, body: res.data.bodies[p.type] ?? p.body }));
      setPolicies(stored);
      setBaseline(stored);
      toast.success("Policies saved");
    });

  return (
    <>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={() => setPolicies(baseline)} />
      <AdminPage title="Policies" subtitle="Policies are linked in your store's footer and at checkout. A policy left empty isn't shown on the store.">
        <div className="space-y-4">
          {policies.map((p) => {
            const published = Boolean(baseline.find((b) => b.type === p.type)?.body);
            return (
              <Card
                key={p.type}
                title={POLICY_INFO[p.type].title}
                actions={
                  published ? (
                    <a href={p.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-[var(--p-text-link,#005bd3)] hover:underline">
                      View on your store <ExternalLink className="size-3" />
                    </a>
                  ) : (
                    <span className="text-xs text-[var(--p-text-subdued)]">Not published</span>
                  )
                }
              >
                <p className="mb-2 text-sm text-[var(--p-text-subdued)]">{POLICY_INFO[p.type].help}</p>
                {canEdit ? (
                  <>
                    <div className="rounded-lg border border-[var(--p-border)]">
                      <RichTextEditor value={p.body} onChange={(html) => setBody(p.type, html)} ariaLabel={POLICY_INFO[p.type].title} minHeight={120} />
                    </div>
                    {!p.body && (
                      <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => setBody(p.type, p.template)}>
                        Insert starter text
                      </Button>
                    )}
                  </>
                ) : p.body ? (
                  <div className="sf-rte prose-sm max-w-none rounded-lg border border-[var(--p-border)] p-3 text-sm" dangerouslySetInnerHTML={{ __html: p.body }} />
                ) : (
                  <p className="text-sm text-[var(--p-text-subdued)]">No policy written yet.</p>
                )}
              </Card>
            );
          })}
        </div>
      </AdminPage>
    </>
  );
}
