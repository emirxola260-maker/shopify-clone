/**
 * Dev helper: issue a gift card in a store and print its code.
 * Run with: pnpm exec tsx --conditions=react-server scripts/issue-gift-card.ts [storeHandle] [amountInMinorUnits]
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: [".env.local", ".env"], quiet: true });

async function main() {
  const [handle = "demo", amount = "2500"] = process.argv.slice(2);
  const { db } = await import("../src/server/db");
  const { issueGiftCard, formatGiftCardCode } = await import("../src/server/modules/gift-cards");
  const org = await db.organization.findUniqueOrThrow({ where: { slug: handle }, select: { id: true } });
  const { giftCard, code } = await issueGiftCard(db, org.id, { initialValue: Number(amount), note: "Issued by scripts/issue-gift-card.ts" });
  process.stdout.write(`${JSON.stringify({ id: giftCard.id, code: formatGiftCardCode(code), balance: giftCard.balance })}\n`);
  await db.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
