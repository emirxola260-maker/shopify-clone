"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp, Eye, EyeOff, GripVertical, Plus, Trash2 } from "lucide-react";
import type { SectionSchema, TemplateData } from "@/storefront/theme/types";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { addableSections, isMainSection, newId, type TargetKey } from "./types";

/**
 * One document's sections, in the order they render. Rows drag to reorder and carry the same moves
 * on buttons, so the keyboard gets there too.
 */
export function SectionTree({
  title,
  targetKey,
  doc,
  schemas,
  selectedId,
  onSelect,
  onChange,
  canWrite,
}: {
  title: string;
  targetKey: TargetKey;
  doc: TemplateData;
  schemas: Record<string, SectionSchema>;
  selectedId: string | null;
  onSelect: (key: TargetKey, id: string) => void;
  onChange: (key: TargetKey, next: TemplateData) => void;
  canWrite: boolean;
}) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const addable = addableSections(schemas, targetKey).filter((s) => !isMainSection(s.type) || !doc.order.some((id) => doc.sections[id]?.type === s.type));

  const move = (id: string, by: number) => {
    const order = [...doc.order];
    const from = order.indexOf(id);
    const to = Math.max(0, Math.min(order.length - 1, from + by));
    if (from === to) return;
    order.splice(to, 0, ...order.splice(from, 1));
    onChange(targetKey, { ...doc, order });
  };

  const dropOn = (id: string) => {
    if (!dragging || dragging === id) return;
    const order = doc.order.filter((s) => s !== dragging);
    order.splice(doc.order.indexOf(id), 0, dragging);
    onChange(targetKey, { ...doc, order });
    setDragging(null);
  };

  const add = (schema: SectionSchema) => {
    const id = newId(Object.keys(doc.sections), schema.type);
    const preset = schema.presets?.[0];
    const blocks: TemplateData["sections"][string]["blocks"] = {};
    const blockOrder: string[] = [];
    for (const [i, b] of (preset?.blocks ?? []).entries()) {
      const def = schema.blocks?.find((d) => d.type === b.type);
      if (!def) continue;
      const blockId = `${b.type}-${i + 1}`;
      blocks[blockId] = { type: b.type, settings: { ...(b.settings ?? {}) } };
      blockOrder.push(blockId);
    }
    onChange(targetKey, {
      sections: { ...doc.sections, [id]: { type: schema.type, settings: { ...(preset?.settings ?? {}) }, ...(blockOrder.length ? { blocks, block_order: blockOrder } : {}) } },
      order: [...doc.order, id],
    });
    setAdding(false);
    onSelect(targetKey, id);
  };

  const remove = (id: string) => {
    const sections = { ...doc.sections };
    delete sections[id];
    onChange(targetKey, { sections, order: doc.order.filter((s) => s !== id) });
  };

  const toggle = (id: string) => {
    const section = doc.sections[id];
    onChange(targetKey, { ...doc, sections: { ...doc.sections, [id]: { ...section, disabled: !section.disabled } } });
  };

  return (
    <section className="py-1" aria-label={title}>
      <h3 className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--p-text-subdued)]">{title}</h3>
      <ul className="px-1">
        {doc.order.map((id, index) => {
          const section = doc.sections[id];
          const schema = schemas[section?.type];
          if (!section) return null;
          return (
            <li
              key={id}
              draggable={canWrite}
              onDragStart={() => setDragging(id)}
              onDragEnd={() => setDragging(null)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => dropOn(id)}
              className={cn("group flex items-center gap-1 rounded-lg pr-1", selectedId === id && "bg-[var(--p-surface-selected)]", dragging === id && "opacity-50")}
            >
              {canWrite && <GripVertical className="size-3.5 shrink-0 cursor-grab text-[var(--p-text-subdued)] opacity-0 group-hover:opacity-100" aria-hidden />}
              <button
                type="button"
                onClick={() => onSelect(targetKey, id)}
                className={cn("min-w-0 flex-1 truncate py-1.5 text-left text-[13px]", section.disabled && "text-[var(--p-text-subdued)] line-through")}
              >
                {schema?.name ?? section.type}
              </button>
              {canWrite && (
                <span className="flex shrink-0 items-center opacity-0 focus-within:opacity-100 group-hover:opacity-100">
                  <IconButton label={`Move ${schema?.name ?? id} up`} disabled={index === 0} onClick={() => move(id, -1)}>
                    <ChevronUp className="size-3.5" />
                  </IconButton>
                  <IconButton label={`Move ${schema?.name ?? id} down`} disabled={index === doc.order.length - 1} onClick={() => move(id, 1)}>
                    <ChevronDown className="size-3.5" />
                  </IconButton>
                  <IconButton label={`${section.disabled ? "Show" : "Hide"} ${schema?.name ?? id}`} onClick={() => toggle(id)}>
                    {section.disabled ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                  </IconButton>
                  <IconButton label={`Remove ${schema?.name ?? id}`} onClick={() => remove(id)}>
                    <Trash2 className="size-3.5" />
                  </IconButton>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {canWrite && addable.length > 0 && (
        <div className="px-2 pb-1">
          {adding ? (
            <ul className="mt-1 max-h-64 overflow-y-auto rounded-lg border border-[var(--p-border)] bg-white p-1" aria-label={`Sections for ${title}`}>
              {addable.map((schema) => (
                <li key={schema.type}>
                  <button type="button" onClick={() => add(schema)} className="w-full rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-[var(--p-surface-hover)]">
                    {schema.name}
                  </button>
                </li>
              ))}
              <li>
                <button type="button" onClick={() => setAdding(false)} className="w-full rounded-md px-2 py-1.5 text-left text-[13px] text-[var(--p-text-subdued)] hover:bg-[var(--p-surface-hover)]">
                  Cancel
                </button>
              </li>
            </ul>
          ) : (
            <Button type="button" variant="ghost" size="sm" className="w-full justify-start text-[var(--p-link)]" onClick={() => setAdding(true)}>
              <Plus className="size-3.5" /> Add section
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function IconButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="rounded p-1 text-[var(--p-text-subdued)] hover:bg-black/5 hover:text-[var(--p-text)] disabled:opacity-30"
    >
      {children}
    </button>
  );
}
