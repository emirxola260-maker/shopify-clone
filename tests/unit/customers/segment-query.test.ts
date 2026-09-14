import { describe, expect, it } from "vitest";
import {
  buildSegmentWhere,
  compileSegmentQuery,
  formatSegmentError,
  parseSegmentQuery,
  resolveSegmentDate,
  segmentTags,
  startOfZonedDay,
  SEGMENT_QUERY_MAX_LENGTH,
  type SegmentCompileContext,
  type SegmentQueryErrorInfo,
} from "@/lib/customers/segment-query";

const NOW = new Date("2026-09-14T12:00:00Z");
const ctx: SegmentCompileContext = { currency: "USD", now: NOW, timeZone: "UTC" };

function where(query: string, context: SegmentCompileContext = ctx) {
  const r = buildSegmentWhere(query, context);
  if (!r.ok) throw new Error(`expected "${query}" to compile, got: ${r.error.message}`);
  return r.where;
}

function error(query: string, context: SegmentCompileContext = ctx): SegmentQueryErrorInfo {
  const r = buildSegmentWhere(query, context);
  if (r.ok) throw new Error(`expected "${query}" to fail, got ${JSON.stringify(r.where)}`);
  return r.error;
}

/** The text an error points at. */
const flagged = (query: string, e: SegmentQueryErrorInfo) => query.slice(e.position, e.position + e.length);

describe("segment query: parsing", () => {
  it("treats an empty or blank query as matching everyone", () => {
    expect(parseSegmentQuery("")).toEqual({ ok: true, ast: null });
    expect(parseSegmentQuery("   \n ")).toEqual({ ok: true, ast: null });
    expect(where("")).toEqual({});
  });

  it("parses a condition into a validated AST with positions", () => {
    const r = parseSegmentQuery("  number_of_orders >= 3");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ast).toEqual({
      type: "condition",
      field: "number_of_orders",
      op: ">=",
      position: 2,
      values: [{ kind: "number", value: 3, raw: "3", position: 22, length: 1 }],
    });
  });

  it("is case-insensitive for keywords, filter names and enum values", () => {
    expect(where("Customer_Tags contains 'vip' and TAX_EXEMPT = TRUE")).toEqual({ AND: [{ tags: { has: "vip" } }, { taxExempt: true }] });
    expect(where("email_subscription_status = 'subscribed'")).toEqual({ emailMarketingState: "SUBSCRIBED" });
    expect(where("customer_account_status = invited")).toEqual({ state: "INVITED" });
    expect(where("country = 'us'")).toEqual({ defaultAddress: { is: { countryCode: "US" } } });
  });

  it("binds AND tighter than OR, honours parentheses and flattens chains", () => {
    expect(where("tax_exempt = true OR number_of_orders > 1 AND amount_spent > 10")).toEqual({
      OR: [{ taxExempt: true }, { AND: [{ numberOfOrders: { gt: 1 } }, { amountSpent: { gt: 1000 } }] }],
    });
    expect(where("(tax_exempt = true OR number_of_orders > 1) AND amount_spent > 10")).toEqual({
      AND: [{ OR: [{ taxExempt: true }, { numberOfOrders: { gt: 1 } }] }, { amountSpent: { gt: 1000 } }],
    });
    expect(where("number_of_orders = 1 AND number_of_orders = 2 AND number_of_orders = 3")).toEqual({ AND: [{ numberOfOrders: 1 }, { numberOfOrders: 2 }, { numberOfOrders: 3 }] });
    expect(where("((number_of_orders = 1))")).toEqual({ numberOfOrders: 1 });
  });

  it("accepts quoted values with escapes and double quotes", () => {
    expect(where(`customer_tags CONTAINS "Wholesale buyers"`)).toEqual({ tags: { has: "Wholesale buyers" } });
    expect(where("customer_tags CONTAINS 'O''Brien'")).toEqual({ tags: { has: "O'Brien" } });
    expect(where("customer_tags CONTAINS 'a\\'b'")).toEqual({ tags: { has: "a'b" } });
    expect(where("customer_tags CONTAINS vip")).toEqual({ tags: { has: "vip" } });
  });

  it("lists the tags a query mentions", () => {
    const r = parseSegmentQuery("customer_tags CONTAINS 'VIP' OR (customer_tags NOT CONTAINS 'b2b' AND customer_tags CONTAINS 'vip')");
    expect(r.ok && segmentTags(r.ast)).toEqual(["vip", "b2b"]);
    expect(segmentTags(null)).toEqual([]);
  });
});

describe("segment query: filters", () => {
  it("converts amount_spent from major to minor units in the store currency", () => {
    expect(where("amount_spent >= 100")).toEqual({ amountSpent: { gte: 10000 } });
    expect(where("amount_spent = 49.99")).toEqual({ amountSpent: 4999 });
    expect(where("amount_spent != 0")).toEqual({ amountSpent: { not: 0 } });
    expect(where("amount_spent < 5")).toEqual({ amountSpent: { lt: 500 } });
    expect(where("amount_spent <= 5.5")).toEqual({ amountSpent: { lte: 550 } });
    expect(where("amount_spent > 1000", { ...ctx, currency: "JPY" })).toEqual({ amountSpent: { gt: 1000 } });
    expect(where("amount_spent > 1.5", { ...ctx, currency: "KWD" })).toEqual({ amountSpent: { gt: 1500 } });
    expect(where("amount_spent BETWEEN 10 AND 20.25")).toEqual({ amountSpent: { gte: 1000, lte: 2025 } });
  });

  it("rejects more decimals than the currency has", () => {
    const q = "amount_spent >= 100.505";
    const e = error(q);
    expect(e.message).toBe("amount_spent can have at most 2 decimals in USD");
    expect(flagged(q, e)).toBe("100.505");
    expect(error("amount_spent > 10.5", { ...ctx, currency: "JPY" }).message).toBe("amount_spent must be a whole number in JPY");
  });

  it("filters on number_of_orders", () => {
    expect(where("number_of_orders = 0")).toEqual({ numberOfOrders: 0 });
    expect(where("number_of_orders BETWEEN 2 AND 5")).toEqual({ numberOfOrders: { gte: 2, lte: 5 } });
    expect(error("number_of_orders > 1.5").message).toBe("number_of_orders must be a whole number");
    expect(error("number_of_orders > -1").message).toBe("number_of_orders can't be negative");
  });

  it("filters on email subscription and account status", () => {
    for (const s of ["SUBSCRIBED", "NOT_SUBSCRIBED", "UNSUBSCRIBED", "PENDING"]) expect(where(`email_subscription_status = '${s}'`)).toEqual({ emailMarketingState: s });
    expect(where("email_subscription_status != 'SUBSCRIBED'")).toEqual({ emailMarketingState: { not: "SUBSCRIBED" } });
    // ENABLED means a storefront account exists (a linked user); DISABLED covers never having made one
    expect(where("customer_account_status = 'enabled'")).toEqual({ state: "ENABLED", userId: { not: null } });
    expect(where("customer_account_status = 'DISABLED'")).toEqual({ OR: [{ state: "DISABLED" }, { state: "ENABLED", userId: null }] });
    expect(where("customer_account_status != 'DISABLED'")).toEqual({ NOT: { OR: [{ state: "DISABLED" }, { state: "ENABLED", userId: null }] } });
    expect(where("customer_account_status != 'declined'")).toEqual({ NOT: { state: "DECLINED" } });
  });

  it("filters on tags, matching every spelling the store uses", () => {
    expect(where("customer_tags CONTAINS 'vip'")).toEqual({ tags: { has: "vip" } });
    expect(where("customer_tags NOT CONTAINS 'vip'")).toEqual({ NOT: { tags: { has: "vip" } } });
    const variants = (tag: string) => (tag.toLowerCase() === "vip" ? ["VIP", "Vip"] : []);
    expect(where("customer_tags CONTAINS 'vip'", { ...ctx, tagVariants: variants })).toEqual({ tags: { hasSome: ["vip", "VIP", "Vip"] } });
    expect(where("customer_tags NOT CONTAINS 'VIP'", { ...ctx, tagVariants: variants })).toEqual({ NOT: { tags: { hasSome: ["VIP", "Vip"] } } });
  });

  it("filters on tax exemption and default address country", () => {
    expect(where("tax_exempt = false")).toEqual({ taxExempt: false });
    expect(where("tax_exempt != true")).toEqual({ taxExempt: false });
    expect(where("country != 'CA'")).toEqual({ NOT: { defaultAddress: { is: { countryCode: "CA" } } } });
    expect(where("country IS NULL")).toEqual({ OR: [{ defaultAddressId: null }, { defaultAddress: { is: { countryCode: null } } }] });
    expect(where("country IS NOT NULL")).toEqual({ defaultAddress: { is: { countryCode: { not: null } } } });
  });

  it("compares dates as whole calendar days", () => {
    const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
    expect(where("created_at = 2026-01-31")).toEqual({ createdAt: { gte: day("2026-01-31"), lt: day("2026-02-01") } });
    expect(where("created_at > 2026-01-31")).toEqual({ createdAt: { gte: day("2026-02-01") } });
    expect(where("created_at >= 2026-01-31")).toEqual({ createdAt: { gte: day("2026-01-31") } });
    expect(where("created_at < '2026-01-31'")).toEqual({ createdAt: { lt: day("2026-01-31") } });
    expect(where("created_at <= 2026-01-31")).toEqual({ createdAt: { lt: day("2026-02-01") } });
    expect(where("created_at != 2026-01-31")).toEqual({ OR: [{ createdAt: { lt: day("2026-01-31") } }, { createdAt: { gte: day("2026-02-01") } }] });
    expect(where("last_order_date BETWEEN 2026-01-01 AND 2026-01-31")).toEqual({ lastOrderAt: { gte: day("2026-01-01"), lt: day("2026-02-01") } });
  });

  it("resolves relative dates from today in the store's time zone", () => {
    const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
    expect(where("last_order_date > -30d")).toEqual({ lastOrderAt: { gte: day("2026-08-16") } });
    expect(where("last_order_date >= -2w")).toEqual({ lastOrderAt: { gte: day("2026-08-31") } });
    expect(where("created_at >= -12m")).toEqual({ createdAt: { gte: day("2025-09-14") } });
    expect(where("created_at >= -1y")).toEqual({ createdAt: { gte: day("2025-09-14") } });
    expect(where("created_at = today")).toEqual({ createdAt: { gte: day("2026-09-14"), lt: day("2026-09-15") } });
    expect(where("created_at = yesterday")).toEqual({ createdAt: { gte: day("2026-09-13"), lt: day("2026-09-14") } });
    // written the "wrong" way round is fine for relative ranges
    expect(where("last_order_date BETWEEN -7d AND -30d")).toEqual({ lastOrderAt: { gte: day("2026-08-15"), lt: day("2026-09-08") } });
  });

  it("clamps month arithmetic to the end of shorter months", () => {
    expect(resolveSegmentDate({ kind: "relative", amount: 1, unit: "m" }, new Date("2026-03-31T10:00:00Z"))).toEqual({ year: 2026, month: 2, day: 28 });
    expect(resolveSegmentDate({ kind: "relative", amount: 14, unit: "m" }, new Date("2026-03-31T10:00:00Z"))).toEqual({ year: 2025, month: 1, day: 31 });
    expect(resolveSegmentDate({ kind: "relative", amount: 1, unit: "y" }, new Date("2028-02-29T10:00:00Z"))).toEqual({ year: 2027, month: 2, day: 28 });
  });

  it("uses day boundaries of the store's time zone, including across DST", () => {
    const ny: SegmentCompileContext = { ...ctx, timeZone: "America/New_York" };
    // 2026-09-14 12:00 UTC is 08:00 in New York (EDT, UTC-4)
    expect(where("created_at = 2026-09-14", ny)).toEqual({ createdAt: { gte: new Date("2026-09-14T04:00:00Z"), lt: new Date("2026-09-15T04:00:00Z") } });
    // winter: EST, UTC-5
    expect(startOfZonedDay(2026, 1, 15, "America/New_York")).toEqual(new Date("2026-01-15T05:00:00Z"));
    // the day DST starts (2026-03-08) is 23 hours long
    expect(where("created_at = 2026-03-08", ny)).toEqual({ createdAt: { gte: new Date("2026-03-08T05:00:00Z"), lt: new Date("2026-03-09T04:00:00Z") } });
    // "today" follows the store's calendar: 01:00 UTC on the 15th is still the 14th in New York
    expect(resolveSegmentDate({ kind: "relative", amount: 0, unit: "d" }, new Date("2026-09-15T01:00:00Z"), "America/New_York")).toEqual({ year: 2026, month: 9, day: 14 });
    expect(startOfZonedDay(2026, 9, 14, "Asia/Tokyo")).toEqual(new Date("2026-09-13T15:00:00Z"));
    // an unknown zone falls back to UTC
    expect(startOfZonedDay(2026, 9, 14, "Not/AZone")).toEqual(new Date("2026-09-14T00:00:00Z"));
  });

  it("supports IS NULL on the last order date (customers who never ordered)", () => {
    expect(where("last_order_date IS NULL")).toEqual({ lastOrderAt: null });
    expect(where("last_order_date is not null")).toEqual({ lastOrderAt: { not: null } });
  });

  it("compiles an AST without re-parsing", () => {
    const r = parseSegmentQuery("number_of_orders > 1");
    expect(r.ok && compileSegmentQuery(r.ast, ctx)).toEqual({ numberOfOrders: { gt: 1 } });
    expect(compileSegmentQuery(null, ctx)).toEqual({});
  });
});

describe("segment query: errors", () => {
  const cases: [query: string, message: string | RegExp, flaggedText: string][] = [
    ["amount_spnt > 1", "Unknown filter 'amount_spnt'. Did you mean amount_spent?", "amount_spnt"],
    ["favourite_colour = 'red'", /^Unknown filter 'favourite_colour'\. Filters: amount_spent, number_of_orders, .* or country\.$/, "favourite_colour"],
    ["amount_spent >", "Expected a value after >", ""],
    ["amount_spent", /^Expected an operator after amount_spent \(=, !=, >, >=, <, <= or BETWEEN\), but found the end of the query$/, ""],
    ["amount_spent CONTAINS 'x'", "amount_spent can't be used with CONTAINS. Use =, !=, >, >=, <, <= or BETWEEN", "CONTAINS"],
    ["customer_tags = 'vip'", "customer_tags can't be used with =. Use CONTAINS or NOT CONTAINS", "="],
    ["created_at IS NULL", /^created_at can't be used with IS NULL/, "IS NULL"],
    ["amount_spent > 'lots'", "amount_spent needs a number, like 100 or 49.99", "'lots'"],
    ["(amount_spent > 1", "This '(' is never closed", "("],
    ["amount_spent > 1)", "There's a ')' without a matching '('", ")"],
    ["()", "Put a filter inside the parentheses", ")"],
    ["tax_exempt = true tax_exempt = false", "Expected AND or OR before 'tax_exempt'", "tax_exempt"],
    ["tax_exempt = true AND", "Expected a filter after AND", ""],
    ["tax_exempt = true OR )", "Expected a filter after OR before ')'", ")"],
    ["AND tax_exempt = true", "Expected a filter name like amount_spent, but found 'AND'", "AND"],
    ["tax_exempt = maybe", "tax_exempt must be true or false", "maybe"],
    ["email_subscription_status = 'foo'", "email_subscription_status must be 'SUBSCRIBED', 'NOT_SUBSCRIBED', 'UNSUBSCRIBED' or 'PENDING'", "'foo'"],
    ["customer_account_status = 'gone'", "customer_account_status must be 'ENABLED', 'DISABLED', 'INVITED' or 'DECLINED'", "'gone'"],
    ["created_at = 2026-02-30", "'2026-02-30' isn't a valid date", "2026-02-30"],
    ["created_at > 'soon'", "created_at needs a date like 2026-01-31, or a relative date like -30d or -12m", "'soon'"],
    ["last_order_date > 30d", "Relative dates start with a minus sign, like -30d", "30d"],
    ["last_order_date > -30days", "'-30d' isn't a number or a relative date like -30d", "-30d"],
    ["amount_spent > 10abc", "'10a' isn't a number", "10a"],
    ["customer_tags CONTAINS 'vip", "This text value is missing its closing quote", "'vip"],
    ["customer_tags CONTAINS ''", "Enter a tag between the quotes", "''"],
    ["customer_tags NOT 'vip'", "NOT can only be used as NOT CONTAINS", "NOT"],
    ["amount_spent BETWEEN 1 5", "Expected AND in amount_spent BETWEEN … AND …", "5"],
    ["amount_spent BETWEEN 500 AND 100", "Put the smaller number first: BETWEEN 100 AND 500", "500 AND 100"],
    ["country = 'USA'", "country needs a two-letter country code, like 'US'", "'USA'"],
    ["country IS 'US'", "Expected IS NULL or IS NOT NULL", "'US'"],
    ["amount_spent ! 5", "Use != for 'not equal'", "!"],
    ["amount_spent > 5 # comment", "Unexpected character '#'", "#"],
    ["customer_tags CONTAINS vip-list", "Unexpected character '-'. Put text values in quotes, like 'vip-list'", "-"],
  ];

  it.each(cases)("%s", (query, message, text) => {
    const e = error(query);
    if (typeof message === "string") expect(e.message).toBe(message);
    else expect(e.message).toMatch(message);
    expect(flagged(query, e)).toBe(text);
    expect(e.position).toBeGreaterThanOrEqual(0);
    expect(e.position).toBeLessThanOrEqual(query.length);
  });

  it("reports the end of the query for missing trailing parts", () => {
    const q = "number_of_orders >= ";
    expect(error(q).position).toBe(q.length);
  });

  it("limits query size, filter count and nesting", () => {
    expect(error("x".repeat(SEGMENT_QUERY_MAX_LENGTH + 1)).message).toBe(`Queries can be at most ${SEGMENT_QUERY_MAX_LENGTH} characters`);
    const many = Array.from({ length: 51 }, () => "tax_exempt = true").join(" OR ");
    expect(error(many).message).toBe("A segment can have at most 50 filters");
    expect(error(`${"(".repeat(11)}tax_exempt = true${")".repeat(11)}`).message).toBe("Parentheses can be nested at most 10 levels deep");
  });

  it("formats a caret line under the offending text", () => {
    const q = "amount_spent >= 10\nAND customer_tags = 'vip'";
    const e = error(q);
    expect(formatSegmentError(q, e)).toEqual({ line: "AND customer_tags = 'vip'", column: 18, caret: `${" ".repeat(18)}^` });
    const end = "amount_spent >";
    expect(formatSegmentError(end, error(end))).toEqual({ line: end, column: end.length, caret: `${" ".repeat(end.length)}^` });
  });
});
