"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ExternalLink, Monitor, Settings2, Smartphone } from "lucide-react";
import { toast } from "sonner";
import type { SectionSchema, TemplateData, TemplateKind, ThemeSettings } from "@/storefront/theme/types";
import { THEME_SETTINGS_GROUPS } from "@/storefront/theme/settings-schema";
import { SettingsForm, type SettingsFormResources } from "@/components/admin/settings-form";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { discardDraftAction, publishThemeAction, saveDraftAction, saveDraftSettingsAction } from "../actions";
import { SectionTree } from "./section-tree";
import { SectionInspector } from "./section-inspector";
import { TEMPLATE_LABELS, targetOf, type EditorDocs, type Selection, type TargetKey } from "./types";

type SaveState = "idle" | "saving" | "saved" | "error";

/**
 * The theme editor: a section tree on the left, the draft in a preview frame in the middle, and the
 * selected section's settings on the right. Edits are written to the theme's draft a moment after
 * they are made — the storefront only changes when the merchant publishes.
 */
export function ThemeEditor({
  handle,
  themeId,
  themeName,
  isLive,
  schemas,
  initialDocs,
  initialSettings,
  hasDraft,
  resources,
  storefrontUrl,
  canWrite,
}: {
  handle: string;
  themeId: string;
  themeName: string;
  isLive: boolean;
  schemas: Record<string, SectionSchema>;
  initialDocs: EditorDocs;
  initialSettings: ThemeSettings;
  hasDraft: boolean;
  resources: SettingsFormResources;
  storefrontUrl: string;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [docs, setDocs] = useState<EditorDocs>(initialDocs);
  const [settings, setSettings] = useState<ThemeSettings>(initialSettings);
  const [template, setTemplate] = useState<TemplateKind>("INDEX");
  const [selection, setSelection] = useState<Selection>(null);
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [state, setState] = useState<SaveState>("idle");
  const [draft, setDraft] = useState(hasDraft);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const savedRef = useRef({ docs: JSON.stringify(initialDocs), settings: JSON.stringify(initialSettings) });
  const templateKey: TargetKey = `template:${template}`;

  /** Persist whatever differs from what the server last confirmed. */
  const flush = useCallback(
    async (nextDocs: EditorDocs, nextSettings: ThemeSettings) => {
      const previous = JSON.parse(savedRef.current.docs) as EditorDocs;
      const changedKeys = (Object.keys(nextDocs) as TargetKey[]).filter((key) => JSON.stringify(nextDocs[key]) !== JSON.stringify(previous[key]));
      const settingsChanged = JSON.stringify(nextSettings) !== savedRef.current.settings;
      if (!changedKeys.length && !settingsChanged) return;
      setState("saving");
      const results = await Promise.all([
        ...changedKeys.map((key) => saveDraftAction(handle, themeId, targetOf(key), nextDocs[key])),
        ...(settingsChanged ? [saveDraftSettingsAction(handle, themeId, nextSettings)] : []),
      ]);
      const failed = results.find((r) => !r.ok);
      if (failed && !failed.ok) {
        setState("error");
        return void toast.error(failed.error);
      }
      savedRef.current = { docs: JSON.stringify(nextDocs), settings: JSON.stringify(nextSettings) };
      setState("saved");
      setDraft(true);
      setVersion((v) => v + 1);
    },
    [handle, themeId],
  );

  // a short pause after the last edit, then the draft is stored and the preview redrawn
  useEffect(() => {
    if (!canWrite) return;
    if (JSON.stringify(docs) === savedRef.current.docs && JSON.stringify(settings) === savedRef.current.settings) return;
    const timer = setTimeout(() => void flush(docs, settings), 700);
    return () => clearTimeout(timer);
  }, [docs, settings, canWrite, flush]);

  // the preview tells us which section was clicked; we tell it which one is selected
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || e.data?.source !== "shopcraft-preview") return;
      if (e.data.type === "select" && typeof e.data.id === "string") {
        const key = ([`template:${template}`, "group:header", "group:footer"] as TargetKey[]).find((k) => docs[k]?.sections[e.data.id]);
        if (key) setSelection({ key, id: e.data.id });
      }
      if (e.data.type === "ready") send();
    };
    const send = () => {
      const id = selection && selection.key !== "theme-settings" ? selection.id : null;
      frame.current?.contentWindow?.postMessage({ source: "shopcraft-editor", type: "highlight", id }, window.location.origin);
      if (id) frame.current?.contentWindow?.postMessage({ source: "shopcraft-editor", type: "scrollTo", id }, window.location.origin);
    };
    window.addEventListener("message", onMessage);
    send();
    return () => window.removeEventListener("message", onMessage);
  }, [selection, docs, template]);

  const update = (key: TargetKey, next: TemplateData) => setDocs((d) => ({ ...d, [key]: next }));
  const select = (key: TargetKey, id: string) => setSelection({ key, id });

  const publish = async () => {
    setBusy(true);
    await flush(docs, settings);
    const res = await publishThemeAction(handle, themeId);
    setBusy(false);
    if (!res.ok) return void toast.error(res.error);
    setDraft(false);
    toast.success(res.data.changed ? "Your changes are live" : "Nothing to publish");
    router.refresh();
  };

  const discard = async () => {
    setBusy(true);
    const res = await discardDraftAction(handle, themeId);
    setBusy(false);
    if (!res.ok) return void toast.error(res.error);
    toast.success("Draft discarded");
    router.refresh();
    window.location.reload();
  };

  const sectionSelection = selection && selection.key !== "theme-settings" ? selection : null;
  const selected = sectionSelection ? docs[sectionSelection.key]?.sections[sectionSelection.id] : null;
  const selectedSchema = selected ? schemas[selected.type] : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b border-[var(--p-border)] bg-white px-3 py-2">
        <Button asChild variant="ghost" size="sm">
          <Link href={`/store/${handle}/online-store/themes`}>
            <ArrowLeft className="size-4" /> Themes
          </Link>
        </Button>
        <span className="text-[13px] font-medium">{themeName}</span>
        <label className="ml-2 flex items-center gap-1.5 text-[13px]">
          <span className="sr-only">Template</span>
          <select
            aria-label="Template"
            className="h-8 rounded-lg border border-input bg-transparent px-2 text-[13px]"
            value={template}
            onChange={(e) => {
              setTemplate(e.target.value as TemplateKind);
              setSelection(null);
            }}
          >
            {(Object.keys(TEMPLATE_LABELS) as TemplateKind[]).map((kind) => (
              <option key={kind} value={kind}>
                {TEMPLATE_LABELS[kind]}
              </option>
            ))}
          </select>
        </label>

        <span className="ml-auto flex items-center gap-1">
          <button type="button" aria-label="Desktop preview" aria-pressed={device === "desktop"} onClick={() => setDevice("desktop")} className={cn("rounded-md p-1.5", device === "desktop" && "bg-[var(--p-surface-selected)]")}>
            <Monitor className="size-4" />
          </button>
          <button type="button" aria-label="Mobile preview" aria-pressed={device === "mobile"} onClick={() => setDevice("mobile")} className={cn("rounded-md p-1.5", device === "mobile" && "bg-[var(--p-surface-selected)]")}>
            <Smartphone className="size-4" />
          </button>
        </span>
        <span aria-live="polite" className="min-w-20 text-right text-xs text-[var(--p-text-subdued)]">
          {state === "saving" ? "Saving…" : state === "saved" ? "Draft saved" : state === "error" ? "Not saved" : draft ? "Unpublished draft" : ""}
        </span>
        <Button asChild variant="ghost" size="sm">
          <a href={storefrontUrl} target="_blank" rel="noreferrer" aria-label="View your store">
            <ExternalLink className="size-4" />
          </a>
        </Button>
        {canWrite && (
          <>
            <Button variant="outline" size="sm" disabled={busy || !draft} onClick={discard}>
              Discard
            </Button>
            <Button size="sm" disabled={busy || !draft} onClick={publish}>
              {busy ? "Publishing…" : isLive ? "Publish" : "Save to theme"}
            </Button>
          </>
        )}
      </header>

      <div className="flex min-h-0 flex-1">
        <nav className="w-64 shrink-0 overflow-y-auto border-r border-[var(--p-border)] bg-white pb-4" aria-label="Sections">
          <SectionTree title="Header" targetKey="group:header" doc={docs["group:header"]} schemas={schemas} selectedId={selection?.key === "group:header" ? selection.id : null} onSelect={select} onChange={update} canWrite={canWrite} />
          <SectionTree title={TEMPLATE_LABELS[template]} targetKey={templateKey} doc={docs[templateKey]} schemas={schemas} selectedId={selection?.key === templateKey ? selection.id : null} onSelect={select} onChange={update} canWrite={canWrite} />
          <SectionTree title="Footer" targetKey="group:footer" doc={docs["group:footer"]} schemas={schemas} selectedId={selection?.key === "group:footer" ? selection.id : null} onSelect={select} onChange={update} canWrite={canWrite} />
          <div className="mt-2 border-t border-[var(--p-border)] px-2 pt-2">
            <Button variant="ghost" size="sm" className={cn("w-full justify-start", selection?.key === "theme-settings" && "bg-[var(--p-surface-selected)]")} onClick={() => setSelection({ key: "theme-settings", id: "" })}>
              <Settings2 className="size-4" /> Theme settings
            </Button>
          </div>
        </nav>

        <div className="min-w-0 flex-1 overflow-auto bg-[var(--p-surface-secondary)] p-4">
          <iframe
            ref={frame}
            key={`${template}-${version}`}
            title="Theme preview"
            src={`/theme-preview/${handle}/${themeId}?template=${template}&v=${version}`}
            className={cn("mx-auto h-full min-h-[600px] rounded-lg border border-[var(--p-border)] bg-white shadow-sm", device === "mobile" ? "w-[390px]" : "w-full")}
          />
        </div>

        <aside className="w-80 shrink-0 overflow-y-auto border-l border-[var(--p-border)] bg-white p-4" aria-label="Settings">
          {selection?.key === "theme-settings" ? (
            <div className="space-y-5">
              <h2 className="text-sm font-semibold">Theme settings</h2>
              {THEME_SETTINGS_GROUPS.map((group) => (
                <section key={group.name}>
                  <h3 className="mb-2 text-[13px] font-semibold">{group.name}</h3>
                  <fieldset disabled={!canWrite}>
                    <legend className="sr-only">{group.name}</legend>
                    <SettingsForm settings={group.settings} values={settings} onChange={(id, v) => setSettings((s) => ({ ...s, [id]: v }))} resources={resources} />
                  </fieldset>
                </section>
              ))}
            </div>
          ) : selected && selectedSchema && sectionSelection ? (
            <div className="space-y-4">
              <h2 className="text-sm font-semibold">{selectedSchema.name}</h2>
              <SectionInspector
                schema={selectedSchema}
                section={selected}
                sectionId={sectionSelection.id}
                doc={docs[sectionSelection.key]}
                onChange={(next) => update(sectionSelection.key, next)}
                resources={resources}
                canWrite={canWrite}
              />
            </div>
          ) : (
            <p className="text-[13px] text-[var(--p-text-subdued)]">Pick a section on the left, or click one in the preview, to change what it shows.</p>
          )}
        </aside>
      </div>
    </div>
  );
}
