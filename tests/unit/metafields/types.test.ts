import { describe, expect, it } from "vitest";
import {
  BASE_TYPE_NAMES,
  TYPES,
  allowedValidations,
  canonicalDateTime,
  canonicalDecimal,
  checkValidations,
  displayValue,
  isEmptyValue,
  isValidTypeName,
  normalizeValidations,
  normalizeValue,
  readValue,
  referenceIds,
  typeLabel,
  typeOptions,
  validateValue,
} from "@/lib/metafields";

const ok = (type: string, raw: string, v = {}, ctx = {}) => {
  const r = normalizeValue(type, raw, v, ctx);
  if (!r.ok) throw new Error(`expected ${type} "${raw}" to pass, got: ${r.error}`);
  return r.value;
};
const err = (type: string, raw: string, v = {}, ctx = {}) => validateValue(type, raw, v, ctx);

describe("registry shape", () => {
  it("describes every base type", () => {
    for (const name of BASE_TYPE_NAMES) {
      const spec = TYPES[name];
      expect(spec.name).toBe(name);
      expect(spec.label).toBeTruthy();
      expect(spec.format).toBeTruthy();
      expect(spec.editor).toBeTruthy();
    }
  });
  it("groups types by category for the picker", () => {
    const groups = typeOptions();
    expect(groups.map((g) => g.label)).toEqual(["Text", "Number", "Date and time", "Measurement", "Reference", "Other"]);
    expect(groups.flatMap((g) => g.types).length).toBe(BASE_TYPE_NAMES.length);
  });
  it("knows which types have lists", () => {
    for (const t of ["single_line_text_field", "number_integer", "number_decimal", "date", "date_time", "url", "color", "product_reference", "variant_reference", "collection_reference", "customer_reference", "page_reference", "file_reference", "metaobject_reference"]) {
      expect(isValidTypeName(`list.${t}`)).toBe(true);
    }
    for (const t of ["multi_line_text_field", "rich_text_field", "boolean", "json", "money", "weight", "rating"]) {
      expect(isValidTypeName(`list.${t}`)).toBe(false);
    }
    expect(isValidTypeName("nonsense")).toBe(false);
    expect(isValidTypeName("list.list.color")).toBe(false);
  });
  it("labels types", () => {
    expect(typeLabel("multi_line_text_field")).toBe("Multi-line text");
    expect(typeLabel("list.product_reference")).toBe("List of products");
    expect(typeLabel("list.url")).toBe("List of URLs");
    expect(allowedValidations("list.single_line_text_field")).toEqual(["min", "max", "regex", "choices", "listMin", "listMax"]);
  });
});

describe("text", () => {
  it("trims and refuses line breaks in single line text", () => {
    expect(ok("single_line_text_field", "  Cotton  ")).toBe("Cotton");
    expect(err("single_line_text_field", "two\nlines")).toBe("Enter a single line of text");
    expect(ok("multi_line_text_field", "a\r\nb")).toBe("a\nb");
  });
  it("applies length, regex and choices", () => {
    expect(err("single_line_text_field", "ab", { min: "3" })).toBe("Must be at least 3 characters");
    expect(err("single_line_text_field", "abcd", { max: "3" })).toBe("Must be at most 3 characters");
    expect(err("single_line_text_field", "AB-12", { regex: "[A-Z]{2}-\\d{3}" })).toBe("Doesn't match the required format");
    expect(ok("single_line_text_field", "AB-123", { regex: "[A-Z]{2}-\\d{3}" })).toBe("AB-123");
    // the whole value must match, not a part of it
    expect(err("single_line_text_field", "xAB-123", { regex: "[A-Z]{2}-\\d{3}" })).not.toBeNull();
    expect(err("single_line_text_field", "Wool", { choices: JSON.stringify(["Cotton", "Linen"]) })).toBe("Choose one of the preset values");
    expect(ok("single_line_text_field", "Linen", { choices: JSON.stringify(["Cotton", "Linen"]) })).toBe("Linen");
  });
});

describe("numbers", () => {
  it("parses integers within the safe range", () => {
    expect(ok("number_integer", " +042 ")).toBe("42");
    expect(ok("number_integer", "-0")).toBe("0");
    expect(err("number_integer", "4.2")).toBe("Enter a whole number");
    expect(err("number_integer", "99999999999999999")).toBe("Enter a whole number");
    expect(err("number_integer", "11", { min: "1", max: "10" })).toBe("Must be at most 10");
    expect(err("number_integer", "0", { min: "1", max: "10" })).toBe("Must be at least 1");
  });
  it("canonicalizes decimals and checks precision", () => {
    expect(canonicalDecimal("0012.500")).toBe("12.5");
    expect(canonicalDecimal("-0.0")).toBe("0");
    expect(canonicalDecimal("1,5")).toBeNull();
    expect(canonicalDecimal("1e5")).toBeNull();
    expect(ok("number_decimal", "3.14159")).toBe("3.14159");
    expect(err("number_decimal", "3.141", { maxPrecision: "2" })).toBe("Use at most 2 decimal places");
    expect(err("number_decimal", "3.5", { maxPrecision: "0" })).toBe("Must be a whole number");
    expect(ok("number_decimal", "3.10", { maxPrecision: "1" })).toBe("3.1");
    expect(err("number_decimal", "10.01", { max: "10" })).toBe("Must be at most 10");
  });
});

describe("booleans, dates, urls, colors", () => {
  it("booleans", () => {
    expect(ok("boolean", "TRUE")).toBe("true");
    expect(err("boolean", "yes")).toBe("Choose true or false");
  });
  it("dates", () => {
    expect(ok("date", "2026-02-28")).toBe("2026-02-28");
    expect(err("date", "2026-02-30")).not.toBeNull();
    expect(err("date", "2026-09-14", { min: "2026-10-01" })).toBe("Must be on or after 2026-10-01");
    expect(err("date", "2026-09-14", { max: "2026-09-01" })).toBe("Must be on or before 2026-09-01");
  });
  it("date and time, with offsets converted to UTC", () => {
    expect(ok("date_time", "2026-09-14T10:30")).toBe("2026-09-14T10:30:00");
    expect(ok("date_time", "2026-09-14 10:30:15")).toBe("2026-09-14T10:30:15");
    expect(canonicalDateTime("2026-09-14T01:30:00+02:00")).toBe("2026-09-13T23:30:00");
    expect(canonicalDateTime("2026-09-14T10:30:00Z")).toBe("2026-09-14T10:30:00");
    expect(err("date_time", "2026-09-14T24:00")).not.toBeNull();
    expect(err("date_time", "2026-09-14T10:00", { max: "2026-09-14T09:00" })).toMatch(/on or before/);
  });
  it("urls are absolute http(s)", () => {
    expect(ok("url", " https://example.com/care ")).toBe("https://example.com/care");
    expect(err("url", "javascript:alert(1)")).not.toBeNull();
    expect(err("url", "ftp://example.com")).not.toBeNull();
    expect(err("url", "/relative")).not.toBeNull();
    expect(err("url", "https://exa mple.com")).not.toBeNull();
  });
  it("colors are #rrggbb", () => {
    expect(ok("color", "#A1B2C3")).toBe("#a1b2c3");
    expect(err("color", "#abc")).not.toBeNull();
    expect(err("color", "red")).not.toBeNull();
  });
});

describe("json, money, measurements, rating", () => {
  it("json is valid and capped", () => {
    expect(ok("json", ' { "a" : [1, 2] } ')).toBe('{"a":[1,2]}');
    expect(err("json", "{a:1}")).toBe("Enter valid JSON");
    expect(err("json", JSON.stringify({ big: "x".repeat(70_000) }))).not.toBeNull();
  });
  it("money uses the store currency and its decimals", () => {
    expect(ok("money", JSON.stringify({ amount: "12.5", currency_code: "usd" }), {}, { currency: "USD" })).toBe('{"amount":"12.50","currency_code":"USD"}');
    expect(ok("money", JSON.stringify({ amount: 1200, currency_code: "JPY" }), {}, { currency: "JPY" })).toBe('{"amount":"1200","currency_code":"JPY"}');
    expect(err("money", JSON.stringify({ amount: "12.505", currency_code: "USD" }), {}, { currency: "USD" })).toBe("Enter an amount");
    expect(err("money", JSON.stringify({ amount: "12", currency_code: "EUR" }), {}, { currency: "USD" })).toBe("Use the store currency (USD)");
    expect(err("money", JSON.stringify({ amount: "5", currency_code: "USD" }), { min: "10" }, { currency: "USD" })).toBe("Must be at least 10");
  });
  it("measurements need a known unit", () => {
    expect(ok("weight", JSON.stringify({ value: "2.5", unit: "kg" }))).toBe('{"value":2.5,"unit":"kg"}');
    expect(err("weight", JSON.stringify({ value: 2, unit: "ml" }))).not.toBeNull();
    expect(err("dimension", JSON.stringify({ value: -1, unit: "cm" }))).toBe("Can't be negative");
    expect(ok("volume", JSON.stringify({ value: 750, unit: "ml" }))).toBe('{"value":750,"unit":"ml"}');
  });
  it("rating takes its scale from the definition", () => {
    const v = { scaleMin: "1", scaleMax: "5" };
    expect(ok("rating", JSON.stringify({ value: "4.5" }), v)).toBe('{"value":"4.5","scale_min":"1","scale_max":"5"}');
    expect(err("rating", JSON.stringify({ value: "6" }), v)).toBe("Must be between 1 and 5");
    expect(err("rating", JSON.stringify({ value: "3" }))).toBe("A rating needs a scale");
    expect(readValue("rating", '{"value":"4.5","scale_min":"1","scale_max":"5"}')).toEqual({ value: 4.5, scale_min: 1, scale_max: 5 });
  });
});

describe("references and lists", () => {
  it("references store an id", () => {
    expect(ok("product_reference", " 0199aa00-1111-7000-8000-000000000001 ")).toBe("0199aa00-1111-7000-8000-000000000001");
    expect(err("product_reference", "not an id!")).toBe("Choose a product");
    expect(referenceIds("product_reference", "abc")).toEqual(["abc"]);
    expect(referenceIds("list.collection_reference", '["a","b"]')).toEqual(["a", "b"]);
    expect(referenceIds("single_line_text_field", "abc")).toEqual([]);
  });
  it("lists are JSON arrays checked item by item", () => {
    expect(ok("list.single_line_text_field", '[" a ", "b"]')).toBe('["a","b"]');
    expect(ok("list.number_integer", '["1", 2]')).toBe("[1,2]");
    expect(ok("list.number_decimal", "[1.50, 2]")).toBe('["1.5","2"]');
    expect(err("list.url", '["https://a.example", "nope"]')).toBe("Item 2: Enter a URL that starts with http:// or https://");
    expect(err("list.number_integer", "[5, 50]", { max: "10" })).toBe("Item 2: Must be at most 10");
    expect(err("list.color", '["#000000"]', { listMin: "2" })).toBe("Add at least 2 items");
    expect(err("list.color", '["#000000","#111111"]', { listMax: "1" })).toBe("Add at most 1 item");
    expect(err("list.color", '{"a":1}')).toBe("Enter a list of values");
    expect(readValue("list.number_integer", "[1,2]")).toEqual([1, 2]);
    expect(readValue("list.number_decimal", '["1.5"]')).toEqual([1.5]);
  });
  it("empty values clear", () => {
    expect(isEmptyValue("single_line_text_field", "   ")).toBe(true);
    expect(isEmptyValue("list.color", "[]")).toBe(true);
    expect(isEmptyValue("number_integer", "0")).toBe(false);
  });
});

describe("definition validations", () => {
  it("accepts sensible settings", () => {
    expect(checkValidations("number_integer", { min: "1", max: "10" })).toEqual({});
    expect(checkValidations("single_line_text_field", { choices: JSON.stringify(["S", "M", "L"]), regex: "[A-Z]" })).toEqual({});
    expect(checkValidations("list.date", { min: "2026-01-01", listMax: "3" })).toEqual({});
    expect(checkValidations("rating", { scaleMin: "0", scaleMax: "10" })).toEqual({});
    expect(checkValidations("list.file_reference", { fileTypes: JSON.stringify(["IMAGE"]) })).toEqual({});
  });
  it("reports what's wrong, by validation", () => {
    expect(checkValidations("number_integer", { min: "10", max: "1" })).toEqual({ max: "Must be greater than or equal to the minimum" });
    expect(checkValidations("number_integer", { min: "x" })).toEqual({ min: "Enter a number" });
    expect(checkValidations("date", { max: "2026-13-01" })).toEqual({ max: "Enter a date" });
    expect(checkValidations("number_integer", { regex: "a" })).toEqual({ regex: "This validation doesn't apply to this type" });
    expect(checkValidations("single_line_text_field", { choices: "[]" })).toEqual({ choices: "Add at least one choice" });
    expect(checkValidations("single_line_text_field", { choices: '["a","a"]' })).toEqual({ choices: "Choices must be unique" });
    expect(checkValidations("number_decimal", { maxPrecision: "12" })).toEqual({ maxPrecision: "Enter a number of decimal places from 0 to 9" });
    expect(checkValidations("metaobject_reference", {})).toEqual({ metaobjectDefinitionId: "Choose a metaobject definition" });
    expect(checkValidations("rating", { scaleMin: "5", scaleMax: "1" })).toEqual({ scaleMax: "Must be greater than the lowest rating" });
    expect(checkValidations("list.color", { listMin: "3", listMax: "2" })).toEqual({ listMax: "Must be greater than or equal to the minimum" });
    expect(checkValidations("file_reference", { fileTypes: '["PDF"]' })).toEqual({ fileTypes: "Choose at least one file type" });
  });
  it("normalizes bounds so equal settings compare equal", () => {
    expect(normalizeValidations("number_decimal", { min: " 1.50 ", max: "" })).toEqual({ min: "1.5" });
    expect(normalizeValidations("date_time", { min: "2026-09-14T10:00" })).toEqual({ min: "2026-09-14T10:00:00" });
  });
});

describe("display", () => {
  it("renders values for read-only places", () => {
    expect(displayValue("boolean", "true")).toBe("True");
    expect(displayValue("money", '{"amount":"12.50","currency_code":"USD"}')).toBe("$12.50");
    expect(displayValue("weight", '{"value":2.5,"unit":"kg"}')).toBe("2.5 kg");
    expect(displayValue("list.product_reference", '["a","b"]', { a: "Jacket" })).toBe("Jacket, b");
    expect(displayValue("rich_text_field", "<p>Hello <b>world</b></p>")).toBe("Hello world");
  });
});
