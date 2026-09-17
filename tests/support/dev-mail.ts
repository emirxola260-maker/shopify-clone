import { existsSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import { DEV_MAIL_DIR } from "@/server/email";

/**
 * Delete the emails a test file left behind in `.data/mail`.
 *
 * Nothing else prunes that directory — the file transport only ever writes to it — so a file that
 * mails in bulk grows it by a hundred JSON documents a run, for ever, and pushes real development
 * mail off the first page of `/dev/mail` (which shows the hundred newest).
 *
 * The predicate is on the *recipient*, never on the timestamp alone: the dev server and a concurrent
 * Playwright worker write into the same directory in the same window, and their mail is not ours to
 * delete. `since` is only a cheap pre-filter on the filename's leading millisecond.
 */
export function sweepDevMail(since: number, isOurs: (to: string[]) => boolean): number {
  if (!existsSync(DEV_MAIL_DIR)) return 0;
  let removed = 0;
  for (const file of readdirSync(DEV_MAIL_DIR)) {
    if (!file.endsWith(".json") || Number(file.split("-")[0]) < since) continue;
    const full = path.join(DEV_MAIL_DIR, file);
    try {
      const mail = JSON.parse(readFileSync(full, "utf8")) as { to?: string[] };
      if (!isOurs(mail.to ?? [])) continue;
      unlinkSync(full);
      removed++;
    } catch {
      // being written as we read it, gone already, or not ours to understand: leave it where it is
    }
  }
  return removed;
}
