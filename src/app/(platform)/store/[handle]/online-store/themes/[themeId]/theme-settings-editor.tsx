"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { SaveBar } from "@/components/admin/save-bar";
import { SettingsForm, type SettingsFormResources } from "@/components/admin/settings-form";
import { Button } from "@/components/ui/button";
import { THEME_SETTINGS_GROUPS } from "@/storefront/theme/settings-schema";
import { saveThemeSettingsAction } from "../actions";

export function ThemeSettingsEditor({ handle, themeId, themeName, previewUrl, initial, resources }: { handle: string; themeId: string; themeName: string; previewUrl: string; initial: Record<string, unknown>; resources: SettingsFormResources }) {
  const router = useRouter();
  const [values, setValues] = useState<Record<string, unknown>>(initial);
  const [baseline, setBaseline] = useState(JSON.stringify(initial));
  const [saving, start] = useTransition();
  const save = () =>
    start(async () => {
      const res = await saveThemeSettingsAction(handle, themeId, values);
      if (!res.ok) return void toast.error(res.error);
      setBaseline(JSON.stringify(values));
      toast.success("Theme settings saved");
      router.refresh();
    });
  return (
    <>
      <SaveBar dirty={JSON.stringify(values) !== baseline} saving={saving} onSave={save} onDiscard={() => setValues(JSON.parse(baseline))} />
      <AdminPage
        title={`${themeName} · Theme settings`}
        backHref={`/store/${handle}/online-store/themes`}
        actions={
          <Button asChild variant="outline" size="sm">
            <a href={previewUrl} target="_blank" rel="noreferrer">
              <ExternalLink className="size-4" /> Preview
            </a>
          </Button>
        }
        narrow
      >
        <div className="space-y-4">
          {THEME_SETTINGS_GROUPS.map((group) => (
            <Card key={group.name} title={group.name}>
              <SettingsForm settings={group.settings} values={values} onChange={(id, v) => setValues((s) => ({ ...s, [id]: v }))} resources={resources} />
            </Card>
          ))}
        </div>
      </AdminPage>
    </>
  );
}
