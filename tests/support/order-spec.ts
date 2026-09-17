import { execFileSync } from "node:child_process";

/**
 * What every e2e spec that works on a real order needs: a placed order, and a way to read the
 * database back.
 *
 * It lives here because the alternative was what the order specs actually had — one copy each of
 * `createOrder`, `id` and `sql`, drifting: the sold-out retry below existed in three of them and
 * not in the other two, so the same flake was fixed three times and still bit the rest.
 */

const ROOT = process.cwd();

export type PlacedOrder = { orderId: string; name: string; statusPageToken: string; totalPrice: number };

export type CreateOrderOptions = { payment: "manual" | "paid"; lines: number; quantity: number; email?: string; handle?: string };

/**
 * Place an order in the demo store through the real order writer (scripts/create-test-order.ts).
 *
 * Retried: other runs order from the same demo catalog, so the variant the fixture picked can sell
 * out before its order commits. A retry re-reads stock and picks one that is still available.
 */
export function createOrder(opts: CreateOrderOptions): PlacedOrder {
  const { handle = "demo", ...rest } = opts;
  for (let attempt = 1; ; attempt++) {
    try {
      const out = execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", "scripts/create-test-order.ts", JSON.stringify({ handle, ...rest })], {
        cwd: ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return JSON.parse(out.trim().split("\n").filter(Boolean).at(-1)!) as PlacedOrder;
    } catch (e) {
      const stderr = String((e as { stderr?: unknown }).stderr ?? "");
      if (attempt >= 5 || !stderr.includes("no longer available")) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400 * attempt);
    }
  }
}

/** An id safe to inline in SQL (the app's ids are UUIDs). */
export function id(value: string) {
  if (!/^[0-9a-f-]{36}$/i.test(value)) throw new Error(`Not a UUID: ${value}`);
  return `'${value}'`;
}

/** Test-only read: run one SELECT returning a single JSON value through psql (DATABASE_URL in .env.local). */
export function sql<T>(query: string): T {
  const url = process.env.DATABASE_URL ?? "";
  if (!url) throw new Error("DATABASE_URL in .env.local is needed to read the database back");
  const out = execFileSync("psql", [url, "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", query], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return JSON.parse(out.trim()) as T;
}
