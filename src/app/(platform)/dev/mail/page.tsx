import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { DEV_MAIL_DIR } from "@/server/email";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Dev inbox" };

type Mail = { id: string; to: string[]; subject: string; html: string; sentAt: string };

/** Development-only inbox for the "file" email transport. */
export default suspended(async function DevMailPage({ searchParams }: PageProps<"/dev/mail">) {
  await connection();
  if (process.env.NODE_ENV === "production") notFound();
  const sp = await searchParams;
  const id = typeof sp.id === "string" ? sp.id : undefined;
  let files: string[] = [];
  try {
    files = (await readdir(DEV_MAIL_DIR)).filter((f) => f.endsWith(".json")).sort().reverse().slice(0, 100);
  } catch {}
  const mails: Mail[] = await Promise.all(files.map(async (f) => JSON.parse(await readFile(path.join(DEV_MAIL_DIR, f), "utf8"))));
  const selected = mails.find((m) => m.id === id) ?? mails[0];

  return (
    <div className="grid h-screen grid-cols-[320px_1fr]">
      <aside className="overflow-y-auto border-r border-[var(--p-border)] bg-white">
        <h1 className="border-b border-[var(--p-border)] p-3 text-sm font-semibold">Dev inbox ({mails.length})</h1>
        <ul>
          {mails.map((m) => (
            <li key={m.id}>
              <a href={`/dev/mail?id=${m.id}`} className={`block border-b border-[var(--p-border)] p-3 text-sm hover:bg-[var(--p-surface-hover)] ${selected?.id === m.id ? "bg-[var(--p-surface-selected)]" : ""}`}>
                <span className="block truncate font-medium">{m.subject}</span>
                <span className="block truncate text-xs text-[var(--p-text-subdued)]">{m.to.join(", ")} · {new Date(m.sentAt).toLocaleTimeString()}</span>
              </a>
            </li>
          ))}
        </ul>
      </aside>
      <main className="bg-white">
        {selected ? <iframe title={selected.subject} srcDoc={selected.html} className="h-full w-full" sandbox="allow-popups allow-popups-to-escape-sandbox" /> : <p className="p-6 text-sm text-[var(--p-text-subdued)]">No emails yet.</p>}
      </main>
    </div>
  );
}, null);
