"use client";

import { useEffect } from "react";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Bold, Italic, Link2, List, ListOrdered, Quote, Redo2, Underline, Undo2 } from "lucide-react";
import { cn } from "@/lib/utils";

/** Merchant rich text (descriptions, pages). Output is sanitized again on the server. */
export function RichTextEditor({ value, onChange, placeholder, minHeight = 160, ariaLabel }: { value: string; onChange: (html: string) => void; placeholder?: string; minHeight?: number; ariaLabel?: string }) {
  const editor = useEditor({
    extensions: [StarterKit.configure({ link: { openOnClick: false, autolink: true, defaultProtocol: "https" }, heading: { levels: [2, 3, 4] } })],
    content: value,
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: "sf-rte prose-sm max-w-none px-3 py-2 outline-none",
        style: `min-height:${minHeight}px`,
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": ariaLabel ?? "Rich text editor",
        ...(placeholder ? { "data-placeholder": placeholder } : {}),
      },
    },
    onUpdate: ({ editor }) => onChange(editor.isEmpty ? "" : editor.getHTML()),
  });

  // keep the editor in sync when the value is reset from outside (e.g. Discard)
  useEffect(() => {
    if (editor && value !== editor.getHTML() && !(value === "" && editor.isEmpty)) editor.commands.setContent(value, { emitUpdate: false });
  }, [value, editor]);

  const state = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e
        ? {
            bold: e.isActive("bold"),
            italic: e.isActive("italic"),
            underline: e.isActive("underline"),
            bullet: e.isActive("bulletList"),
            ordered: e.isActive("orderedList"),
            quote: e.isActive("blockquote"),
            link: e.isActive("link"),
            block: e.isActive("heading", { level: 2 }) ? "h2" : e.isActive("heading", { level: 3 }) ? "h3" : e.isActive("heading", { level: 4 }) ? "h4" : "p",
          }
        : null,
  });

  const btn = (active: boolean | undefined, label: string, onClick: () => void, icon: React.ReactNode) => (
    <button type="button" aria-label={label} aria-pressed={Boolean(active)} onMouseDown={(e) => e.preventDefault()} onClick={onClick} className={cn("grid size-7 place-items-center rounded-md hover:bg-[var(--p-surface-hover)]", active && "bg-[var(--p-surface-selected)]")}>
      {icon}
    </button>
  );

  return (
    <div className="overflow-hidden rounded-lg border border-[var(--p-border-strong)] bg-white focus-within:ring-2 focus-within:ring-[var(--p-link)]/30">
      <div className="flex flex-wrap items-center gap-0.5 border-b border-[var(--p-border)] bg-[var(--p-surface-secondary)] px-1.5 py-1">
        <select
          aria-label="Text style"
          className="h-7 rounded-md bg-transparent px-1 text-xs"
          value={state?.block ?? "p"}
          onChange={(e) => {
            const v = e.target.value;
            const chain = editor?.chain().focus();
            if (!chain) return;
            if (v === "p") chain.setParagraph().run();
            else chain.toggleHeading({ level: Number(v.slice(1)) as 2 | 3 | 4 }).run();
          }}
        >
          <option value="p">Paragraph</option>
          <option value="h2">Heading 2</option>
          <option value="h3">Heading 3</option>
          <option value="h4">Heading 4</option>
        </select>
        <span className="mx-1 h-4 w-px bg-[var(--p-border)]" />
        {btn(state?.bold, "Bold", () => editor?.chain().focus().toggleBold().run(), <Bold className="size-3.5" />)}
        {btn(state?.italic, "Italic", () => editor?.chain().focus().toggleItalic().run(), <Italic className="size-3.5" />)}
        {btn(state?.underline, "Underline", () => editor?.chain().focus().toggleUnderline().run(), <Underline className="size-3.5" />)}
        <span className="mx-1 h-4 w-px bg-[var(--p-border)]" />
        {btn(state?.bullet, "Bulleted list", () => editor?.chain().focus().toggleBulletList().run(), <List className="size-3.5" />)}
        {btn(state?.ordered, "Numbered list", () => editor?.chain().focus().toggleOrderedList().run(), <ListOrdered className="size-3.5" />)}
        {btn(state?.quote, "Quote", () => editor?.chain().focus().toggleBlockquote().run(), <Quote className="size-3.5" />)}
        {btn(state?.link, "Link", () => {
          if (!editor) return;
          if (editor.isActive("link")) return void editor.chain().focus().unsetLink().run();
          const href = window.prompt("Link URL");
          if (href) editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
        }, <Link2 className="size-3.5" />)}
        <span className="ml-auto flex">
          {btn(false, "Undo", () => editor?.chain().focus().undo().run(), <Undo2 className="size-3.5" />)}
          {btn(false, "Redo", () => editor?.chain().focus().redo().run(), <Redo2 className="size-3.5" />)}
        </span>
      </div>
      <EditorContent editor={editor} className="text-sm" />
    </div>
  );
}
