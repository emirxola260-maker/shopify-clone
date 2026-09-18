import { describe, expect, it } from "vitest";
import { csvCell, csvLine, CUSTOMER_CSV_HEADERS, customerCsvValues } from "@/lib/customers/csv";
import { accountStatusLabel, addressLines, customerDisplayName, customerForLabel, locationLabel } from "@/lib/customers/format";
import { customerCreateSchema, customerUpdateSchema, dedupeTags, isBlankAddress, emptyAddressForm, marketingConsentSchema, normalizeEmail, normalizePhone, segmentInputSchema } from "@/lib/customers/schemas";
import { parseCustomerSort } from "@/lib/customers/list";

describe("customer CSV", () => {
  it("quotes cells with commas, quotes and line breaks", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell("a, b")).toBe('"a, b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("two\nlines")).toBe('"two\nlines"');
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell(12)).toBe("12");
    expect(csvCell(true)).toBe("true");
    expect(csvLine(["a", 1, null])).toBe("a,1,\r\n");
  });

  it("defuses spreadsheet formulas but keeps plain numbers and phones", () => {
    expect(csvCell("=HYPERLINK(\"http://x\")")).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("-2+3+cmd|' /C calc'!A0")).toBe("'-2+3+cmd|' /C calc'!A0");
    expect(csvCell("+1 555")).toBe("'+1 555");
    expect(csvCell("+15550102030")).toBe("+15550102030");
    expect(csvCell("-12.50")).toBe("-12.50");
  });

  it("maps a customer to the export columns", () => {
    const values = customerCsvValues(
      {
        id: "c1",
        firstName: "Ada",
        lastName: "Lovelace",
        email: "ada@example.com",
        phone: "+15550102030",
        emailMarketingState: "SUBSCRIBED",
        amountSpent: 12345,
        numberOfOrders: 3,
        note: "VIP, calls first",
        taxExempt: true,
        tags: ["vip", "b2b"],
        createdAt: new Date("2026-01-02T03:04:05Z"),
        defaultAddress: { company: null, address1: "1 Main St", address2: null, city: "Springfield", provinceCode: "IL", countryCode: "US", zip: "62701", phone: null },
      },
      "USD",
    );
    expect(values).toHaveLength(CUSTOMER_CSV_HEADERS.length);
    expect(csvLine(values)).toBe('c1,Ada,Lovelace,ada@example.com,yes,SUBSCRIBED,,1 Main St,,Springfield,IL,US,62701,,+15550102030,123.45,3,"VIP, calls first",yes,"vip, b2b",2026-01-02T03:04:05.000Z\r\n');
    expect(customerCsvValues({ ...baseCustomer, amountSpent: 1000 }, "JPY")[15]).toBe("1000");
  });
});

const baseCustomer = {
  id: "c2",
  firstName: null,
  lastName: null,
  email: null,
  phone: null,
  emailMarketingState: "NOT_SUBSCRIBED",
  amountSpent: 0,
  numberOfOrders: 0,
  note: null,
  taxExempt: false,
  tags: [],
  createdAt: new Date(0),
  defaultAddress: null,
};

describe("customer input", () => {
  it("normalizes phone numbers so formatting doesn't defeat uniqueness", () => {
    expect(normalizePhone("+1 (555) 010-2030")).toBe("+15550102030");
    expect(normalizePhone("020 7946 0958")).toBe("02079460958");
    expect(normalizePhone("  ")).toBeNull();
    expect(normalizePhone("call me")).toBeUndefined();
    expect(normalizePhone("+12")).toBeUndefined();
  });

  /**
   * One customer per address per store, whatever case it was typed in, is enforced by a unique
   * index over lower("email") — so every writer has to fold the same way. This is that one way.
   */
  it("folds and trims an email address, and calls a blank one nothing", () => {
    expect(normalizeEmail("  Ada@Example.COM ")).toBe("ada@example.com");
    expect(normalizeEmail("ada@example.com")).toBe("ada@example.com");
    expect(normalizeEmail("   ")).toBeNull();
    expect(normalizeEmail("")).toBeNull();
    expect(normalizeEmail(null)).toBeNull();
    expect(normalizeEmail(undefined)).toBeNull();
    // the fold is a fold, not a match pattern: wildcards stay literal characters
    expect(normalizeEmail("A_n%@X.com")).toBe("a_n%@x.com");
  });

  it("drops blank and case-insensitive duplicate tags, keeping the first spelling", () => {
    expect(dedupeTags(["VIP", " vip ", "b2b", "", "Vip", "B2B"])).toEqual(["VIP", "b2b"]);
  });

  it("validates and normalizes the new customer form", () => {
    const ok = customerCreateSchema.safeParse({ firstName: " Ada ", lastName: "", email: " Ada@Example.COM ", phone: "", note: "  hi  ", tags: ["a", "A"], taxExempt: false, acceptsMarketing: true, address: null });
    expect(ok.success && ok.data).toEqual({ firstName: "Ada", lastName: null, email: "ada@example.com", phone: null, note: "hi", tags: ["a"], taxExempt: false, acceptsMarketing: true, address: null });
    const bad = customerCreateSchema.safeParse({ firstName: "", lastName: "", email: "nope", phone: "abc", note: "", tags: ["a,b"], taxExempt: false, acceptsMarketing: false, address: null });
    expect(bad.success).toBe(false);
    const messages = bad.success ? [] : bad.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    expect(messages).toEqual(["email: Enter a valid email address", "phone: Enter a valid phone number, like +1 555 010 2030", "tags.0: Tags can't contain commas"]);
  });

  it("changes only the keys an update sends", () => {
    expect(customerUpdateSchema.parse({ note: "" })).toEqual({ note: null });
    expect(customerUpdateSchema.parse({ email: "", phone: "+44 20 7946 0958" })).toEqual({ email: null, phone: "+442079460958" });
    expect(customerUpdateSchema.parse({})).toEqual({});
  });

  it("accepts only the editable consent states and levels", () => {
    expect(marketingConsentSchema.safeParse({ state: "SUBSCRIBED", optInLevel: "CONFIRMED_OPT_IN" }).success).toBe(true);
    const redacted = marketingConsentSchema.safeParse({ state: "REDACTED", optInLevel: "UNKNOWN" });
    expect(redacted.success).toBe(false);
    expect(redacted.success ? null : redacted.error.issues[0].message).toBe("Choose an email subscription status");
  });

  it("requires a segment name", () => {
    expect(segmentInputSchema.safeParse({ name: "  ", query: "tax_exempt = true" }).success).toBe(false);
    expect(segmentInputSchema.parse({ name: " VIPs ", query: "tax_exempt = true" })).toEqual({ name: "VIPs", query: "tax_exempt = true" });
  });

  it("treats an address form with only a country as blank", () => {
    expect(isBlankAddress(emptyAddressForm("US"))).toBe(true);
    expect(isBlankAddress({ ...emptyAddressForm("US"), city: "Springfield" })).toBe(false);
  });

  it("falls back to the default sort", () => {
    expect(parseCustomerSort("amount_spent_desc")).toBe("amount_spent_desc");
    expect(parseCustomerSort("nope")).toBe("created_desc");
    expect(parseCustomerSort(undefined)).toBe("created_desc");
  });
});

describe("customer display", () => {
  it("names a customer by name, email or phone", () => {
    expect(customerDisplayName({ firstName: "Ada", lastName: "Lovelace", email: "a@x.com" })).toBe("Ada Lovelace");
    expect(customerDisplayName({ firstName: null, lastName: " ", email: "a@x.com" })).toBe("a@x.com");
    expect(customerDisplayName({ phone: "+15550102030" })).toBe("+15550102030");
    expect(customerDisplayName({})).toBe("Unnamed customer");
  });

  it("formats locations with a subdivision code or a free-text region", () => {
    expect(locationLabel({ city: "Springfield", provinceCode: "IL", countryCode: "US" })).toBe("Springfield IL, United States");
    expect(locationLabel({ city: "London", province: "Greater London", countryCode: "GB" })).toBe("London, Greater London, United Kingdom");
    expect(locationLabel({ countryCode: "ca" })).toBe("Canada");
    expect(locationLabel(null)).toBe("");
    expect(addressLines({ firstName: "Ada", lastName: "L", address1: "1 Main St", city: "Springfield", provinceCode: "IL", zip: "62701", countryCode: "US" })).toEqual(["Ada L", "1 Main St", "Springfield IL 62701", "United States"]);
  });

  it("describes the account from the linked user, not only the state", () => {
    expect(accountStatusLabel({ state: "ENABLED", userId: null })).toBe("No account yet");
    expect(accountStatusLabel({ state: "ENABLED", userId: "u1" })).toBe("Has an account");
    expect(accountStatusLabel({ state: "INVITED", userId: null })).toBe("Invited to create an account");
    expect(accountStatusLabel({ state: "DISABLED", userId: "u1" })).toBe("Account disabled");
  });

  it("says how long someone has been a customer", () => {
    const now = new Date("2026-09-14T12:00:00Z");
    expect(customerForLabel(new Date("2026-09-14T08:00:00Z"), now)).toBe("Customer since today");
    expect(customerForLabel(new Date("2026-09-13T08:00:00Z"), now)).toBe("Customer for 1 day");
    expect(customerForLabel(new Date("2026-06-01T08:00:00Z"), now)).toBe("Customer for 3 months");
    expect(customerForLabel(new Date("2024-01-01T08:00:00Z"), now)).toBe("Customer for 2 years");
  });
});
