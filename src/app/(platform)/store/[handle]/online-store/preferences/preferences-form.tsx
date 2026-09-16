"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { SaveBar } from "@/components/admin/save-bar";
import { uploadFile } from "@/components/admin/media-uploader";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { savePreferencesAction } from "./actions";

export type PreferencesValues = {
  seoTitle: string;
  seoDescription: string;
  socialImageFileId: string | null;
  passwordEnabled: boolean;
  storefrontPasswordMessage: string;
};

/** How the store looks in search results and when it is shared, and whether it is open at all. */
export function PreferencesForm({
  handle,
  initial,
  initialImageUrl,
  hasPassword,
  storefrontHost,
  canWrite,
}: {
  handle: string;
  initial: PreferencesValues;
  initialImageUrl: string | null;
  hasPassword: boolean;
  storefrontHost: string;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [form, setForm] = useState(initial);
  const [password, setPassword] = useState("");
  const [imageUrl, setImageUrl] = useState(initialImageUrl);
  const [baseline, setBaseline] = useState(JSON.stringify(initial));
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [saving, start] = useTransition();
  const fileInput = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const messageId = useId();
  const set = <K extends keyof PreferencesValues>(key: K, value: PreferencesValues[K]) => setForm((f) => ({ ...f, [key]: value }));
  const dirty = JSON.stringify(form) !== baseline || password !== "";

  const save = () =>
    start(async () => {
      const res = await savePreferencesAction(handle, { ...form, password: password || null });
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        return void toast.error(res.error);
      }
      setErrors({});
      setBaseline(JSON.stringify(form));
      setPassword("");
      toast.success("Preferences saved");
      router.refresh();
    });

  return (
    <>
      <SaveBar
        dirty={canWrite && dirty}
        saving={saving}
        onSave={save}
        onDiscard={() => {
          setForm(JSON.parse(baseline));
          setPassword("");
        }}
      />
      <AdminPage title="Preferences" subtitle="How your store looks in search results, and who can see it." narrow>
        <div className="space-y-4">
          <Card title="Title and meta description">
            <p className="mb-3 text-[13px] text-[var(--p-text-subdued)]">Used for your home page, and anywhere a page has nothing of its own.</p>
            <div className="space-y-3">
              <Field label="Home page title" htmlFor={titleId} error={errors.seoTitle?.[0] ?? null}>
                <Input id={titleId} value={form.seoTitle} maxLength={70} disabled={!canWrite || saving} onChange={(e) => set("seoTitle", e.target.value)} />
              </Field>
              <Field label="Home page meta description" htmlFor={descriptionId} error={errors.seoDescription?.[0] ?? null}>
                <Textarea id={descriptionId} rows={3} value={form.seoDescription} maxLength={320} disabled={!canWrite || saving} onChange={(e) => set("seoDescription", e.target.value)} />
              </Field>
            </div>
          </Card>

          <Card title="Social sharing image">
            <p className="mb-3 text-[13px] text-[var(--p-text-subdued)]">Shown when a link to your store is shared and the page has no image of its own.</p>
            <input
              ref={fileInput}
              type="file"
              accept="image/*"
              hidden
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                try {
                  const media = await uploadFile(handle, file);
                  set("socialImageFileId", media.id);
                  setImageUrl(media.url);
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Upload failed");
                }
              }}
            />
            {imageUrl && form.socialImageFileId ? (
              <div className="flex items-center gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={imageUrl} alt="" className="h-20 w-36 rounded-lg border border-[var(--p-border)] object-cover" />
                {canWrite && (
                  <>
                    <Button type="button" variant="outline" size="sm" onClick={() => fileInput.current?.click()}>
                      Change
                    </Button>
                    <Button type="button" variant="ghost" size="sm" onClick={() => set("socialImageFileId", null)}>
                      Remove
                    </Button>
                  </>
                )}
              </div>
            ) : (
              canWrite && (
                <Button type="button" variant="outline" size="sm" onClick={() => fileInput.current?.click()}>
                  Add image
                </Button>
              )
            )}
          </Card>

          <Card title="Password page">
            <fieldset className="space-y-3" disabled={!canWrite || saving}>
              <legend className="sr-only">Password page</legend>
              <label className="flex items-start gap-2 text-[13px]">
                <Checkbox checked={form.passwordEnabled} onCheckedChange={(c) => set("passwordEnabled", c === true)} aria-label="Restrict access to visitors with the password" />
                <span>
                  Restrict access to visitors with the password
                  <span className="block text-[var(--p-text-subdued)]">Everyone else sees the password page at {storefrontHost}.</span>
                </span>
              </label>
              <Field label={hasPassword ? "New password" : "Password"} htmlFor="storefront-password" help={hasPassword ? "Leave empty to keep the password you have." : "At least 4 characters."} error={errors.password?.[0] ?? null}>
                <Input id="storefront-password" type="text" autoComplete="off" value={password} maxLength={72} onChange={(e) => setPassword(e.target.value)} />
              </Field>
              <Field label="Message for your visitors" htmlFor={messageId} error={errors.storefrontPasswordMessage?.[0] ?? null}>
                <Textarea id={messageId} rows={3} value={form.storefrontPasswordMessage} maxLength={1000} onChange={(e) => set("storefrontPasswordMessage", e.target.value)} />
              </Field>
            </fieldset>
          </Card>
        </div>
      </AdminPage>
    </>
  );
}
