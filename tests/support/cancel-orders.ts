/**
 * E2E helper: cancel (restocking) and delete the orders of one email, so a spec leaves the demo
 * store's stock and order list as it found them.
 * Run with: pnpm exec tsx --conditions=react-server tests/support/cancel-orders.ts '{"email":"someone@example.com"}'
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: [".env.local", ".env"], quiet: true });

async function main() {
  const input = JSON.parse(process.argv[2] ?? "{}") as { email?: string };
  if (!input.email || !/^[\w.+-]+@example\.com$/.test(input.email)) throw new Error("pass an @example.com email");
  const { db } = await import("../../src/server/db");
  const { cancelOrder } = await import("../../src/server/modules/orders/operations");
  const orders = await db.order.findMany({ where: { email: input.email }, select: { id: true, storeId: true, cancelledAt: true } });
  for (const o of orders) {
    if (!o.cancelledAt) {
      await cancelOrder(o.storeId, o.id, { reason: "STAFF", refund: true, restock: true, notifyCustomer: false }, null).catch((e) => console.error(String(e).slice(0, 200)));
    }
    await db.order.delete({ where: { id: o.id } });
  }
  process.stdout.write(`${JSON.stringify({ orders: orders.length })}\n`);
  await db.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
