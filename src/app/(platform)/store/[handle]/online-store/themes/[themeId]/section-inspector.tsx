"use client";

import { ChevronDown, ChevronUp, Plus, Trash2 } from "lucide-react";
import type { BlockData, SectionData, SectionSchema, TemplateData } from "@/storefront/theme/types";
import { SettingsForm, type SettingsFormResources } from "@/components/admin/settings-form";
import { Button } from "@/components/ui/button";
import { newId } from "./types";

/** The settings of the selected section, and of each of its blocks. */
export function SectionInspector({
  schema,
  section,
  sectionId,
  doc,
  onChange,
  resources,
  canWrite,
}: {
  schema: SectionSchema;
  section: SectionData;
  sectionId: string;
  doc: TemplateData;
  onChange: (next: TemplateData) => void;
  resources: SettingsFormResources;
  canWrite: boolean;
}) {
  const put = (next: SectionData) => onChange({ ...doc, sections: { ...doc.sections, [sectionId]: next } });
  const setSetting = (id: string, value: unknown) => put({ ...section, settings: { ...section.settings, [id]: value } });
  const blockOrder = section.block_order ?? [];
  const blocks = section.blocks ?? {};

  const setBlock = (id: string, next: BlockData) => put({ ...section, blocks: { ...blocks, [id]: next } });
  const addBlock = (type: string) => {
    const id = newId(Object.keys(blocks), type);
    put({ ...section, blocks: { ...blocks, [id]: { type, settings: {} } }, block_order: [...blockOrder, id] });
  };
  const removeBlock = (id: string) => {
    const next = { ...blocks };
    delete next[id];
    put({ ...section, blocks: next, block_order: blockOrder.filter((b) => b !== id) });
  };
  const moveBlock = (id: string, by: number) => {
    const order = [...blockOrder];
    const from = order.indexOf(id);
    const to = Math.max(0, Math.min(order.length - 1, from + by));
    if (from === to) return;
    order.splice(to, 0, ...order.splice(from, 1));
    put({ ...section, block_order: order });
  };

  const countOf = (type: string) => blockOrder.filter((id) => blocks[id]?.type === type).length;
  const addable = (schema.blocks ?? []).filter((def) => (!def.limit || countOf(def.type) < def.limit) && blockOrder.length < (schema.maxBlocks ?? 50));

  return (
    <div className="space-y-5">
      {schema.settings.length > 0 ? (
        <fieldset disabled={!canWrite}>
          <legend className="sr-only">{schema.name} settings</legend>
          <SettingsForm settings={schema.settings} values={section.settings} onChange={setSetting} resources={resources} />
        </fieldset>
      ) : (
        <p className="text-[13px] text-[var(--p-text-subdued)]">This section has nothing to set.</p>
      )}

      {schema.blocks?.length ? (
        <div className="space-y-2 border-t border-[var(--p-border)] pt-4">
          <h3 className="text-[13px] font-semibold">Blocks</h3>
          {blockOrder.length === 0 && <p className="text-[13px] text-[var(--p-text-subdued)]">No blocks yet.</p>}
          <ul className="space-y-2">
            {blockOrder.map((id, index) => {
              const block = blocks[id];
              const def = schema.blocks?.find((d) => d.type === block?.type);
              if (!block || !def) return null;
              return (
                <li key={id} className="rounded-lg border border-[var(--p-border)] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-medium">{def.name}</span>
                    {canWrite && (
                      <span className="flex items-center">
                        <button type="button" aria-label={`Move ${def.name} up`} disabled={index === 0} onClick={() => moveBlock(id, -1)} className="rounded p-1 text-[var(--p-text-subdued)] hover:bg-black/5 disabled:opacity-30">
                          <ChevronUp className="size-3.5" />
                        </button>
                        <button type="button" aria-label={`Move ${def.name} down`} disabled={index === blockOrder.length - 1} onClick={() => moveBlock(id, 1)} className="rounded p-1 text-[var(--p-text-subdued)] hover:bg-black/5 disabled:opacity-30">
                          <ChevronDown className="size-3.5" />
                        </button>
                        <button type="button" aria-label={`Remove ${def.name}`} onClick={() => removeBlock(id)} className="rounded p-1 text-[var(--p-text-subdued)] hover:bg-black/5">
                          <Trash2 className="size-3.5" />
                        </button>
                      </span>
                    )}
                  </div>
                  {def.settings.length > 0 && (
                    <fieldset className="mt-3" disabled={!canWrite}>
                      <legend className="sr-only">{def.name}</legend>
                      <SettingsForm settings={def.settings} values={block.settings} onChange={(key, value) => setBlock(id, { ...block, settings: { ...block.settings, [key]: value } })} resources={resources} />
                    </fieldset>
                  )}
                </li>
              );
            })}
          </ul>
          {canWrite && addable.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1">
              {addable.map((def) => (
                <Button key={def.type} type="button" variant="outline" size="sm" onClick={() => addBlock(def.type)}>
                  <Plus className="size-3.5" /> {def.name}
                </Button>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
