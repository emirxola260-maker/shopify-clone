/**
 * Customer segment query language (a small, Shopify-like filter syntax).
 *
 *   amount_spent >= 100 AND (customer_tags CONTAINS 'vip' OR number_of_orders > 5)
 *   last_order_date > -30d AND email_subscription_status = 'SUBSCRIBED'
 *   created_at BETWEEN 2026-01-01 AND 2026-03-31 AND country = 'US'
 *
 * parseSegmentQuery() turns the text into a validated AST (or an error with the offset and
 * length of the offending text); compileSegmentQuery() turns the AST into a Prisma `where` for
 * Customer. Both are pure: the store currency, the time zone and "now" come from the caller.
 * Keywords, filter names and enum values are case-insensitive.
 */
import type { Prisma } from "@/generated/prisma/client";
import { minorUnitDigits, parseMoney } from "@/lib/money";

// ───────────── public types ─────────────

export type SegmentField =
  | "amount_spent"
  | "number_of_orders"
  | "email_subscription_status"
  | "customer_tags"
  | "customer_account_status"
  | "last_order_date"
  | "created_at"
  | "tax_exempt"
  | "country";

export type SegmentComparison = "=" | "!=" | ">" | ">=" | "<" | "<=";
export type SegmentOperator = SegmentComparison | "between" | "contains" | "not_contains" | "is_null" | "is_not_null";

export type SegmentDate = { kind: "absolute"; year: number; month: number; day: number } | { kind: "relative"; amount: number; unit: "d" | "w" | "m" | "y" };

export type SegmentValue =
  /** `raw` keeps the number as written (amount_spent converts it to minor units exactly) */
  | { kind: "number"; value: number; raw: string; position: number; length: number }
  | { kind: "date"; date: SegmentDate; position: number; length: number }
  | { kind: "text"; value: string; position: number; length: number }
  | { kind: "boolean"; value: boolean; position: number; length: number };

export type SegmentCondition = {
  type: "condition";
  field: SegmentField;
  op: SegmentOperator;
  /** none for IS [NOT] NULL, two for BETWEEN, one otherwise */
  values: SegmentValue[];
  /** where the filter name starts */
  position: number;
};

export type SegmentNode = SegmentCondition | { type: "and" | "or"; children: SegmentNode[] };

export type SegmentQueryErrorInfo = { message: string; position: number; length: number };

export type SegmentParseResult = { ok: true; ast: SegmentNode | null } | { ok: false; error: SegmentQueryErrorInfo };

export class SegmentQueryError extends Error {
  name = "SegmentQueryError";
  constructor(
    message: string,
    public position: number,
    public length = 1,
  ) {
    super(message);
  }
  toJSON(): SegmentQueryErrorInfo {
    return { message: this.message, position: this.position, length: this.length };
  }
}

export const SEGMENT_QUERY_MAX_LENGTH = 2000;
const MAX_CONDITIONS = 50;
const MAX_DEPTH = 10;

export const EMAIL_SUBSCRIPTION_STATUSES = ["SUBSCRIBED", "NOT_SUBSCRIBED", "UNSUBSCRIBED", "PENDING"] as const;
export const CUSTOMER_ACCOUNT_STATUSES = ["ENABLED", "DISABLED", "INVITED", "DECLINED"] as const;

type Kind = "money" | "count" | "date" | "enum" | "tags" | "boolean" | "country";

const COMPARISONS: readonly SegmentOperator[] = ["=", "!=", ">", ">=", "<", "<="];

const FIELD_SPECS: Record<SegmentField, { kind: Kind; ops: readonly SegmentOperator[]; nullable?: boolean }> = {
  amount_spent: { kind: "money", ops: [...COMPARISONS, "between"] },
  number_of_orders: { kind: "count", ops: [...COMPARISONS, "between"] },
  email_subscription_status: { kind: "enum", ops: ["=", "!="] },
  customer_tags: { kind: "tags", ops: ["contains", "not_contains"] },
  customer_account_status: { kind: "enum", ops: ["=", "!="] },
  last_order_date: { kind: "date", ops: [...COMPARISONS, "between", "is_null", "is_not_null"], nullable: true },
  created_at: { kind: "date", ops: [...COMPARISONS, "between"] },
  tax_exempt: { kind: "boolean", ops: ["=", "!="] },
  country: { kind: "country", ops: ["=", "!=", "is_null", "is_not_null"], nullable: true },
};

export const SEGMENT_FIELDS = Object.keys(FIELD_SPECS) as SegmentField[];

/** Reference shown next to the query editor. */
export const SEGMENT_FIELD_HELP: { field: SegmentField; description: string; example: string }[] = [
  { field: "amount_spent", description: "Total spent, in the store currency", example: "amount_spent >= 100" },
  { field: "number_of_orders", description: "Orders placed", example: "number_of_orders BETWEEN 2 AND 5" },
  { field: "email_subscription_status", description: "SUBSCRIBED, NOT_SUBSCRIBED, UNSUBSCRIBED or PENDING", example: "email_subscription_status = 'SUBSCRIBED'" },
  { field: "customer_tags", description: "Has (or lacks) a tag", example: "customer_tags CONTAINS 'vip'" },
  { field: "customer_account_status", description: "ENABLED (has an account), DISABLED (no account), INVITED or DECLINED", example: "customer_account_status = 'ENABLED'" },
  { field: "last_order_date", description: "Date of the latest order (dates or -30d, -12m)", example: "last_order_date > -30d" },
  { field: "created_at", description: "Date the customer was added", example: "created_at >= 2026-01-01" },
  { field: "tax_exempt", description: "Tax exemption", example: "tax_exempt = true" },
  { field: "country", description: "Country code of the default address", example: "country = 'US'" },
];

const OP_TEXT: Record<SegmentOperator, string> = {
  "=": "=",
  "!=": "!=",
  ">": ">",
  ">=": ">=",
  "<": "<",
  "<=": "<=",
  between: "BETWEEN",
  contains: "CONTAINS",
  not_contains: "NOT CONTAINS",
  is_null: "IS NULL",
  is_not_null: "IS NOT NULL",
};

function listText(items: readonly string[], conjunction = "or") {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} ${conjunction} ${items.at(-1)}`;
}

// ───────────── tokenizer ─────────────

type TokenType = "lparen" | "rparen" | "op" | "word" | "string" | "number" | "date" | "relative" | "eof";
type Token = { type: TokenType; value: string; start: number; end: number };

const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";
const isWordStart = (c: string | undefined) => c !== undefined && /[A-Za-z_]/.test(c);
const isWordChar = (c: string | undefined) => c !== undefined && /[A-Za-z0-9_]/.test(c);

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = input.length;
  while (i < n) {
    const c = input[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const start = i;
    if (c === "(" || c === ")") {
      tokens.push({ type: c === "(" ? "lparen" : "rparen", value: c, start, end: i + 1 });
      i++;
      continue;
    }
    if (c === "=" || c === "!" || c === "<" || c === ">") {
      const two = input.slice(i, i + 2);
      if (two === ">=" || two === "<=" || two === "!=" || two === "<>") {
        tokens.push({ type: "op", value: two === "<>" ? "!=" : two, start, end: i + 2 });
        i += 2;
        continue;
      }
      if (c === "!") throw new SegmentQueryError("Use != for 'not equal'", start, 1);
      tokens.push({ type: "op", value: c, start, end: i + 1 });
      i++;
      continue;
    }
    if (c === "'" || c === '"') {
      let value = "";
      let j = i + 1;
      let closed = false;
      while (j < n) {
        const ch = input[j];
        if (ch === "\\" && j + 1 < n) {
          value += input[j + 1];
          j += 2;
          continue;
        }
        if (ch === c) {
          // a doubled quote is an escaped quote: 'O''Brien'
          if (input[j + 1] === c) {
            value += c;
            j += 2;
            continue;
          }
          closed = true;
          j++;
          break;
        }
        value += ch;
        j++;
      }
      if (!closed) throw new SegmentQueryError("This text value is missing its closing quote", start, n - start);
      tokens.push({ type: "string", value, start, end: j });
      i = j;
      continue;
    }
    // -30d (relative date) or -5 (negative number)
    if (c === "-" && isDigit(input[i + 1])) {
      let j = i + 1;
      while (isDigit(input[j])) j++;
      const unit = input[j]?.toLowerCase();
      if (unit && "dwmy".includes(unit) && !isWordChar(input[j + 1])) {
        tokens.push({ type: "relative", value: input.slice(i, j + 1).toLowerCase(), start, end: j + 1 });
        i = j + 1;
        continue;
      }
      if (input[j] === "." && isDigit(input[j + 1])) {
        j++;
        while (isDigit(input[j])) j++;
      }
      if (isWordChar(input[j])) throw new SegmentQueryError(`'${input.slice(i, j + 1)}' isn't a number or a relative date like -30d`, start, j + 1 - start);
      tokens.push({ type: "number", value: input.slice(i, j), start, end: j });
      i = j;
      continue;
    }
    if (isDigit(c)) {
      const date = /^\d{4}-\d{2}-\d{2}/.exec(input.slice(i));
      if (date && !isWordChar(input[i + date[0].length])) {
        tokens.push({ type: "date", value: date[0], start, end: i + date[0].length });
        i += date[0].length;
        continue;
      }
      let j = i;
      while (isDigit(input[j])) j++;
      if (input[j] === "." && isDigit(input[j + 1])) {
        j++;
        while (isDigit(input[j])) j++;
      }
      if (isWordChar(input[j])) {
        const unit = input[j].toLowerCase();
        if ("dwmy".includes(unit) && !isWordChar(input[j + 1])) {
          throw new SegmentQueryError(`Relative dates start with a minus sign, like -${input.slice(i, j + 1)}`, start, j + 1 - start);
        }
        throw new SegmentQueryError(`'${input.slice(i, j + 1)}' isn't a number`, start, j + 1 - start);
      }
      tokens.push({ type: "number", value: input.slice(i, j), start, end: j });
      i = j;
      continue;
    }
    if (isWordStart(c)) {
      let j = i + 1;
      while (isWordChar(input[j])) j++;
      tokens.push({ type: "word", value: input.slice(i, j), start, end: j });
      i = j;
      continue;
    }
    // characters that usually belong to an unquoted value (vip-list, a@b.com)
    const hint = "-.@+&/:".includes(c) ? ". Put text values in quotes, like 'vip-list'" : "";
    throw new SegmentQueryError(`Unexpected character '${c}'${hint}`, start, 1);
  }
  tokens.push({ type: "eof", value: "", start: n, end: n });
  return tokens;
}

// ───────────── parser ─────────────

const KEYWORDS = new Set(["AND", "OR", "NOT", "CONTAINS", "BETWEEN", "IS", "NULL"]);

function describe(t: Token) {
  if (t.type === "eof") return "the end of the query";
  if (t.type === "string") return `'${t.value}'`;
  return `'${t.value}'`;
}

/** Levenshtein distance, for "Did you mean …?" on unknown filter names. */
function distance(a: string, b: string) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

function daysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

class Parser {
  private i = 0;
  private conditions = 0;
  private depth = 0;
  constructor(private tokens: Token[]) {}

  private peek() {
    return this.tokens[this.i];
  }
  private next() {
    return this.tokens[this.i++];
  }
  private isKeyword(t: Token, keyword: string) {
    return t.type === "word" && t.value.toUpperCase() === keyword;
  }
  private fail(message: string, t: Token): never {
    throw new SegmentQueryError(message, t.start, Math.max(1, t.end - t.start));
  }

  parse(): SegmentNode | null {
    if (this.peek().type === "eof") return null;
    const node = this.parseOr(null);
    const t = this.peek();
    if (t.type !== "eof") {
      if (t.type === "rparen") this.fail("There's a ')' without a matching '('", t);
      this.fail(`Expected AND or OR before ${describe(t)}`, t);
    }
    return node;
  }

  private parseOr(after: string | null): SegmentNode {
    const children = [this.parseAnd(after)];
    while (this.isKeyword(this.peek(), "OR")) {
      this.next();
      children.push(this.parseAnd("OR"));
    }
    return children.length === 1 ? children[0] : { type: "or", children: children.flatMap((c) => (c.type === "or" ? c.children : [c])) };
  }

  private parseAnd(after: string | null): SegmentNode {
    const children = [this.parsePrimary(after)];
    while (this.isKeyword(this.peek(), "AND")) {
      this.next();
      children.push(this.parsePrimary("AND"));
    }
    return children.length === 1 ? children[0] : { type: "and", children: children.flatMap((c) => (c.type === "and" ? c.children : [c])) };
  }

  private parsePrimary(after: string | null): SegmentNode {
    const t = this.peek();
    const where = after ? ` after ${after}` : "";
    if (t.type === "lparen") {
      this.next();
      if (++this.depth > MAX_DEPTH) this.fail(`Parentheses can be nested at most ${MAX_DEPTH} levels deep`, t);
      if (this.peek().type === "rparen") this.fail("Put a filter inside the parentheses", this.peek());
      const node = this.parseOr(null);
      const close = this.peek();
      if (close.type !== "rparen") {
        if (close.type === "eof") this.fail("This '(' is never closed", t);
        this.fail(`Expected AND, OR or ')' before ${describe(close)}`, close);
      }
      this.next();
      this.depth--;
      return node;
    }
    if (t.type === "eof") this.fail(`Expected a filter${where}`, t);
    if (t.type === "rparen") this.fail(`Expected a filter${where} before ')'`, t);
    if (t.type !== "word" || KEYWORDS.has(t.value.toUpperCase())) {
      this.fail(`Expected a filter name like amount_spent${where}, but found ${describe(t)}`, t);
    }
    return this.parseCondition();
  }

  private parseCondition(): SegmentCondition {
    const fieldToken = this.next();
    const name = fieldToken.value.toLowerCase();
    if (!(name in FIELD_SPECS)) {
      const best = SEGMENT_FIELDS.map((f) => ({ f, d: distance(name, f) })).sort((a, b) => a.d - b.d)[0];
      const hint = best && best.d <= 3 ? ` Did you mean ${best.f}?` : ` Filters: ${listText(SEGMENT_FIELDS)}.`;
      this.fail(`Unknown filter '${fieldToken.value}'.${hint}`, fieldToken);
    }
    if (++this.conditions > MAX_CONDITIONS) this.fail(`A segment can have at most ${MAX_CONDITIONS} filters`, fieldToken);
    const field = name as SegmentField;
    const spec = FIELD_SPECS[field];
    const allowed = listText(spec.ops.map((o) => OP_TEXT[o]));

    // operator
    const opToken = this.next();
    let op: SegmentOperator;
    let opEnd = opToken.end;
    if (opToken.type === "op") op = opToken.value as SegmentComparison;
    else if (this.isKeyword(opToken, "CONTAINS")) op = "contains";
    else if (this.isKeyword(opToken, "BETWEEN")) op = "between";
    else if (this.isKeyword(opToken, "NOT")) {
      const second = this.next();
      if (!this.isKeyword(second, "CONTAINS")) this.fail("NOT can only be used as NOT CONTAINS", opToken);
      op = "not_contains";
      opEnd = second.end;
    } else if (this.isKeyword(opToken, "IS")) {
      let second = this.next();
      let negated = false;
      if (this.isKeyword(second, "NOT")) {
        negated = true;
        second = this.next();
      }
      if (!this.isKeyword(second, "NULL")) this.fail(`Expected ${negated ? "IS NOT NULL" : "IS NULL or IS NOT NULL"}`, second);
      op = negated ? "is_not_null" : "is_null";
      opEnd = second.end;
    } else {
      this.fail(`Expected an operator after ${field} (${allowed}), but found ${describe(opToken)}`, opToken);
    }
    if (!spec.ops.includes(op)) {
      throw new SegmentQueryError(`${field} can't be used with ${OP_TEXT[op]}. Use ${allowed}`, opToken.start, opEnd - opToken.start);
    }

    const condition: SegmentCondition = { type: "condition", field, op, values: [], position: fieldToken.start };
    if (op === "is_null" || op === "is_not_null") return condition;

    const first = this.parseValue(field, OP_TEXT[op]);
    condition.values.push(first);
    if (op === "between") {
      const and = this.next();
      if (!this.isKeyword(and, "AND")) this.fail(`Expected AND in ${field} BETWEEN … AND …`, and);
      const second = this.parseValue(field, "AND");
      if (first.kind === "number" && second.kind === "number" && first.value > second.value) {
        throw new SegmentQueryError(`Put the smaller number first: BETWEEN ${second.raw} AND ${first.raw}`, first.position, second.position + second.length - first.position);
      }
      condition.values.push(second);
    }
    return condition;
  }

  private parseValue(field: SegmentField, after: string): SegmentValue {
    const t = this.next();
    const spec = FIELD_SPECS[field];
    const at = { position: t.start, length: Math.max(1, t.end - t.start) };
    if (t.type === "eof") this.fail(`Expected a value after ${after}`, t);

    switch (spec.kind) {
      case "money":
      case "count": {
        if (t.type !== "number") this.fail(`${field} needs a number, like ${field === "amount_spent" ? "100 or 49.99" : "3"}`, t);
        const value = Number(t.value);
        if (spec.kind === "count" && !Number.isInteger(value)) this.fail(`${field} must be a whole number`, t);
        if (value < 0) this.fail(`${field} can't be negative`, t);
        return { kind: "number", value, raw: t.value, ...at };
      }
      case "date": {
        let date: SegmentDate | null = null;
        if (t.type === "relative") {
          const unit = t.value.at(-1) as "d" | "w" | "m" | "y";
          date = { kind: "relative", amount: Number(t.value.slice(1, -1)), unit };
        } else if (this.isKeyword(t, "TODAY")) date = { kind: "relative", amount: 0, unit: "d" };
        else if (this.isKeyword(t, "YESTERDAY")) date = { kind: "relative", amount: 1, unit: "d" };
        else if (t.type === "date" || (t.type === "string" && /^\d{4}-\d{2}-\d{2}$/.test(t.value.trim()))) {
          const [year, month, day] = t.value.trim().split("-").map(Number);
          if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) || year < 1900 || year > 9999) this.fail(`'${t.value.trim()}' isn't a valid date`, t);
          date = { kind: "absolute", year, month, day };
        }
        if (!date) this.fail(`${field} needs a date like 2026-01-31, or a relative date like -30d or -12m`, t);
        return { kind: "date", date, ...at };
      }
      case "enum": {
        const options: readonly string[] = field === "email_subscription_status" ? EMAIL_SUBSCRIPTION_STATUSES : CUSTOMER_ACCOUNT_STATUSES;
        const raw = t.type === "string" || (t.type === "word" && !KEYWORDS.has(t.value.toUpperCase())) ? t.value.trim().toUpperCase() : null;
        if (raw === null || !options.includes(raw)) this.fail(`${field} must be ${listText(options.map((o) => `'${o}'`))}`, t);
        return { kind: "text", value: raw, ...at };
      }
      case "tags": {
        if (t.type !== "string" && (t.type !== "word" || KEYWORDS.has(t.value.toUpperCase()))) this.fail(`Put the tag in quotes, like ${field} ${after} 'vip'`, t);
        const value = t.value.trim();
        if (!value) this.fail("Enter a tag between the quotes", t);
        if (value.length > 255) this.fail("Tags can be at most 255 characters", t);
        return { kind: "text", value, ...at };
      }
      case "boolean": {
        const raw = t.type === "word" || t.type === "string" ? t.value.trim().toLowerCase() : "";
        if (raw !== "true" && raw !== "false") this.fail(`${field} must be true or false`, t);
        return { kind: "boolean", value: raw === "true", ...at };
      }
      case "country": {
        const raw = t.type === "string" || (t.type === "word" && !KEYWORDS.has(t.value.toUpperCase())) ? t.value.trim().toUpperCase() : "";
        if (!/^[A-Z]{2}$/.test(raw)) this.fail(`${field} needs a two-letter country code, like 'US'`, t);
        return { kind: "text", value: raw, ...at };
      }
    }
  }
}

/** Parse a segment query. An empty (or blank) query is valid and matches every customer (ast: null). */
export function parseSegmentQuery(input: string): SegmentParseResult {
  if (input.length > SEGMENT_QUERY_MAX_LENGTH) return { ok: false, error: { message: `Queries can be at most ${SEGMENT_QUERY_MAX_LENGTH} characters`, position: SEGMENT_QUERY_MAX_LENGTH, length: 1 } };
  try {
    return { ok: true, ast: new Parser(tokenize(input)).parse() };
  } catch (e) {
    if (e instanceof SegmentQueryError) return { ok: false, error: e.toJSON() };
    throw e;
  }
}

// ───────────── dates ─────────────

const DAY_MS = 86_400_000;

function validZone(timeZone: string | undefined) {
  if (!timeZone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

function zonedParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour") % 24, minute: get("minute"), second: get("second") };
}

/** Offset of `timeZone` from UTC at `date`, in ms (positive east of Greenwich). */
function zoneOffset(date: Date, timeZone: string) {
  const p = zonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** The instant a calendar day starts in `timeZone`. */
export function startOfZonedDay(year: number, month: number, day: number, timeZone = "UTC"): Date {
  const zone = validZone(timeZone);
  const guess = Date.UTC(year, month - 1, day);
  const first = guess - zoneOffset(new Date(guess), zone);
  // across a DST change the offset at midnight differs from the offset at the first guess
  const second = guess - zoneOffset(new Date(first), zone);
  return new Date(second);
}

/** Calendar day that a relative/absolute segment date points at, in the store's time zone. */
export function resolveSegmentDate(date: SegmentDate, now: Date, timeZone = "UTC"): { year: number; month: number; day: number } {
  if (date.kind === "absolute") return { year: date.year, month: date.month, day: date.day };
  const today = zonedParts(now, validZone(timeZone));
  if (date.unit === "d" || date.unit === "w") {
    const back = date.amount * (date.unit === "w" ? 7 : 1);
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day) - back * DAY_MS);
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
  }
  const months = date.amount * (date.unit === "y" ? 12 : 1);
  const index = today.year * 12 + (today.month - 1) - months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return { year, month, day: Math.min(today.day, daysInMonth(year, month)) };
}

function dayRange(date: SegmentDate, now: Date, timeZone: string) {
  const d = resolveSegmentDate(date, now, timeZone);
  const start = startOfZonedDay(d.year, d.month, d.day, timeZone);
  const next = new Date(Date.UTC(d.year, d.month - 1, d.day) + DAY_MS);
  const end = startOfZonedDay(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), timeZone);
  return { start, end };
}

// ───────────── compiler ─────────────

export type SegmentCompileContext = {
  /** store currency: amount_spent is written in major units and compared in minor units */
  currency: string;
  now: Date;
  /** the store's IANA time zone; dates are calendar days there (default UTC) */
  timeZone?: string;
  /** every spelling of a tag in the store (tags match case-insensitively); defaults to the tag itself */
  tagVariants?: (tag: string) => string[];
};

type Where = Prisma.CustomerWhereInput;
type NumberFilter = number | { not?: number; gt?: number; gte?: number; lt?: number; lte?: number };
type DateFilter = { gte?: Date; lt?: Date };

function numberValue(c: SegmentCondition, i: number) {
  const v = c.values[i];
  if (v?.kind !== "number") throw new SegmentQueryError(`${c.field} needs a number`, c.position);
  return v;
}

function textValue(c: SegmentCondition) {
  const v = c.values[0];
  if (v?.kind !== "text") throw new SegmentQueryError(`${c.field} needs a value`, c.position);
  return v.value;
}

function compareNumber(op: SegmentOperator, value: number): NumberFilter {
  switch (op) {
    case "=":
      return value;
    case "!=":
      return { not: value };
    case ">":
      return { gt: value };
    case ">=":
      return { gte: value };
    case "<":
      return { lt: value };
    case "<=":
      return { lte: value };
    default:
      throw new Error(`unsupported number operator ${op}`);
  }
}

function toMinor(v: Extract<SegmentValue, { kind: "number" }>, currency: string) {
  const minor = parseMoney(v.raw, currency);
  if (minor === null) {
    const digits = minorUnitDigits(currency);
    throw new SegmentQueryError(digits === 0 ? `amount_spent must be a whole number in ${currency}` : `amount_spent can have at most ${digits} decimals in ${currency}`, v.position, v.length);
  }
  return minor;
}

/**
 * Customer.state defaults to ENABLED ("may log in") and a storefront account exists once a user is
 * linked (src/server/modules/customer-accounts), so, as in Shopify: ENABLED = has an account,
 * DISABLED = no account (never created, or disabled by the store), INVITED and DECLINED as stored.
 */
function accountStatusWhere(value: (typeof CUSTOMER_ACCOUNT_STATUSES)[number]): Where {
  switch (value) {
    case "ENABLED":
      return { state: "ENABLED", userId: { not: null } };
    case "DISABLED":
      return { OR: [{ state: "DISABLED" }, { state: "ENABLED", userId: null }] };
    default:
      return { state: value };
  }
}

const onNumberColumn = (field: SegmentField, filter: NumberFilter): Where => (field === "amount_spent" ? { amountSpent: filter } : { numberOfOrders: filter });
const onDateColumn = (field: SegmentField, filter: DateFilter): Where => (field === "last_order_date" ? { lastOrderAt: filter } : { createdAt: filter });

function compileCondition(c: SegmentCondition, ctx: SegmentCompileContext): Where {
  const tz = validZone(ctx.timeZone);
  switch (c.field) {
    case "amount_spent":
    case "number_of_orders": {
      const convert = (i: number) => {
        const v = numberValue(c, i);
        return c.field === "amount_spent" ? toMinor(v, ctx.currency) : v.value;
      };
      if (c.op === "between") return onNumberColumn(c.field, { gte: convert(0), lte: convert(1) });
      return onNumberColumn(c.field, compareNumber(c.op, convert(0)));
    }
    case "last_order_date":
    case "created_at": {
      if (c.op === "is_null" || c.op === "is_not_null") {
        // only last_order_date is nullable (the parser rejects IS NULL on created_at)
        if (c.field !== "last_order_date") throw new SegmentQueryError(`${c.field} can't be used with ${OP_TEXT[c.op]}`, c.position);
        return { lastOrderAt: c.op === "is_null" ? null : { not: null } };
      }
      const ranges = c.values.map((v) => {
        if (v.kind !== "date") throw new SegmentQueryError(`${c.field} needs a date`, v.position, v.length);
        return dayRange(v.date, ctx.now, tz);
      });
      const [a, b] = ranges;
      const on = (filter: DateFilter) => onDateColumn(c.field, filter);
      switch (c.op) {
        case "=":
          return on({ gte: a.start, lt: a.end });
        case "!=":
          return { OR: [on({ lt: a.start }), on({ gte: a.end })] };
        case ">":
          return on({ gte: a.end });
        case ">=":
          return on({ gte: a.start });
        case "<":
          return on({ lt: a.start });
        case "<=":
          return on({ lt: a.end });
        case "between": {
          // both days are included; relative dates may be written in either order
          const [lo, hi] = a.start <= b.start ? [a, b] : [b, a];
          return on({ gte: lo.start, lt: hi.end });
        }
        default:
          throw new Error(`unsupported date operator ${c.op}`);
      }
    }
    case "email_subscription_status": {
      const value = textValue(c) as (typeof EMAIL_SUBSCRIPTION_STATUSES)[number];
      return c.op === "=" ? { emailMarketingState: value } : { emailMarketingState: { not: value } };
    }
    case "customer_account_status": {
      const value = textValue(c) as (typeof CUSTOMER_ACCOUNT_STATUSES)[number];
      const match = accountStatusWhere(value);
      return c.op === "=" ? match : { NOT: match };
    }
    case "customer_tags": {
      const tag = textValue(c);
      const variants = [...new Set([tag, ...(ctx.tagVariants?.(tag) ?? [])])];
      const has: Where = variants.length === 1 ? { tags: { has: variants[0] } } : { tags: { hasSome: variants } };
      return c.op === "contains" ? has : { NOT: has };
    }
    case "tax_exempt": {
      const v = c.values[0];
      if (v?.kind !== "boolean") throw new SegmentQueryError("tax_exempt must be true or false", c.position);
      return { taxExempt: c.op === "=" ? v.value : !v.value };
    }
    case "country": {
      if (c.op === "is_null") return { OR: [{ defaultAddressId: null }, { defaultAddress: { is: { countryCode: null } } }] };
      if (c.op === "is_not_null") return { defaultAddress: { is: { countryCode: { not: null } } } };
      const code = textValue(c);
      const match: Where = { defaultAddress: { is: { countryCode: code } } };
      return c.op === "=" ? match : { NOT: match };
    }
  }
}

function compileNode(node: SegmentNode, ctx: SegmentCompileContext): Where {
  if (node.type === "condition") return compileCondition(node, ctx);
  const children = node.children.map((child) => compileNode(child, ctx));
  return node.type === "and" ? { AND: children } : { OR: children };
}

/** Compile a parsed query into a Customer `where` (empty object for an empty query). Throws SegmentQueryError. */
export function compileSegmentQuery(ast: SegmentNode | null, ctx: SegmentCompileContext): Where {
  return ast ? compileNode(ast, ctx) : {};
}

/** Parse and compile in one step. */
export function buildSegmentWhere(input: string, ctx: SegmentCompileContext): { ok: true; where: Where; ast: SegmentNode | null } | { ok: false; error: SegmentQueryErrorInfo } {
  const parsed = parseSegmentQuery(input);
  if (!parsed.ok) return parsed;
  try {
    return { ok: true, where: compileSegmentQuery(parsed.ast, ctx), ast: parsed.ast };
  } catch (e) {
    if (e instanceof SegmentQueryError) return { ok: false, error: e.toJSON() };
    throw e;
  }
}

/** Every tag a query mentions (lower-cased), so callers can look up the store's spellings. */
export function segmentTags(ast: SegmentNode | null): string[] {
  if (!ast) return [];
  if (ast.type === "condition") return ast.field === "customer_tags" && ast.values[0]?.kind === "text" ? [ast.values[0].value.toLowerCase()] : [];
  return [...new Set(ast.children.flatMap(segmentTags))];
}

/** "Expected a value after >= (column 17)" with a caret line for monospace display. */
export function formatSegmentError(input: string, error: SegmentQueryErrorInfo) {
  const lineStart = input.lastIndexOf("\n", Math.max(0, error.position - 1)) + 1;
  const lineEndIndex = input.indexOf("\n", error.position);
  const line = input.slice(lineStart, lineEndIndex === -1 ? undefined : lineEndIndex);
  const column = error.position - lineStart;
  const width = Math.max(1, Math.min(error.length, line.length - column || 1));
  return { line, column, caret: `${" ".repeat(column)}${"^".repeat(width)}` };
}
