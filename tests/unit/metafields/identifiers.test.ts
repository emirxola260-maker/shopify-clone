import { describe, expect, it } from "vitest";
import { OWNERS, isOwnerType, keyError, namespaceError, ownerBySlug, ownerResource, regexError, splitIdentifier, suggestKey, toValidationList, toValidationMap, typeHandleError } from "@/lib/metafields";
import { definitionInputSchema, metaobjectDefinitionInputSchema } from "@/lib/metafields/schemas";

describe("namespace and key", () => {
  it("accepts lower-case identifiers of 2 to 64 characters", () => {
    expect(namespaceError("custom")).toBeNull();
    expect(keyError("care_guide-2")).toBeNull();
    expect(keyError("a")).toBe("Key must be 2 to 64 characters");
    expect(keyError("x".repeat(65))).toBe("Key must be 2 to 64 characters");
    expect(keyError("Care")).toBe("Key must be lower case");
    expect(keyError("care guide")).toBe("Key can only contain letters, numbers, underscores and hyphens");
    expect(keyError("")).toBe("Key is required");
  });
  it("refuses the reserved namespace", () => {
    expect(namespaceError("shopify")).toBe('The "shopify" namespace is reserved');
    expect(typeHandleError("shopify")).not.toBeNull();
    expect(namespaceError("shopify_custom")).toBeNull();
  });
  it("suggests a key from a name", () => {
    expect(suggestKey("Care guide")).toBe("care_guide");
    expect(suggestKey("  Wash temp. (°C)  ")).toBe("wash_temp_c");
    expect(suggestKey("Crème brûlée")).toBe("creme_brulee");
    expect(suggestKey("!")).toBe("");
    expect(suggestKey("x".repeat(80)).length).toBe(64);
  });
  it("splits namespace.key", () => {
    expect(splitIdentifier("custom.care_guide")).toEqual({ namespace: "custom", key: "care_guide" });
  });
});

describe("validation storage", () => {
  it("round-trips the stored array and drops junk", () => {
    const map = toValidationMap([{ name: "min", value: "1" }, { name: "bogus", value: "x" }, { name: "max", value: 5 }, null, { name: "regex", value: "" }]);
    expect(map).toEqual({ min: "1" });
    expect(toValidationList({ max: "9", min: "1" })).toEqual([
      { name: "min", value: "1" },
      { name: "max", value: "9" },
    ]);
    expect(toValidationMap("nope")).toEqual({});
  });
  it("refuses risky or broken patterns", () => {
    expect(regexError("[A-Z]{2}-\\d+")).toBeNull();
    expect(regexError("\\d{5}(-\\d{4})?")).toBeNull();
    expect(regexError("(red|green|blue)")).toBeNull();
    expect(regexError("(a+)+")).not.toBeNull();
    expect(regexError("(\\w*)*x")).not.toBeNull();
    expect(regexError("(a|ab)*")).not.toBeNull();
    expect(regexError("((ab)+)+")).not.toBeNull();
    expect(regexError("(a)\\1")).not.toBeNull();
    expect(regexError("[unclosed")).toBe("This isn't a valid regular expression");
    expect(regexError("x".repeat(201))).not.toBeNull();
  });
});

describe("owners", () => {
  it("maps owners to their permission", () => {
    expect(ownerResource("PRODUCT")).toBe("products");
    expect(ownerResource("PRODUCTVARIANT")).toBe("products");
    expect(ownerResource("COLLECTION")).toBe("products");
    expect(ownerResource("CUSTOMER")).toBe("customers");
    expect(ownerResource("ORDER")).toBe("orders");
    expect(ownerResource("DRAFTORDER")).toBe("orders");
    expect(ownerResource("PAGE")).toBe("content");
    expect(ownerResource("ARTICLE")).toBe("content");
    expect(ownerResource("SHOP")).toBe("settings");
    expect(ownerResource("LOCATION")).toBe("settings");
    expect(isOwnerType("PRODUCT")).toBe(true);
    expect(isOwnerType("product")).toBe(false);
  });
  it("lists the custom data owners with slugs", () => {
    expect(OWNERS.map((o) => o.label)).toEqual(["Products", "Variants", "Collections", "Customers", "Orders", "Draft orders", "Pages", "Blog posts", "Locations", "Shop"]);
    expect(ownerBySlug("draft-orders")?.type).toBe("DRAFTORDER");
    expect(ownerBySlug("metaobjects")).toBeNull();
  });
});

describe("input schemas", () => {
  it("parses a definition", () => {
    const parsed = definitionInputSchema.parse({ name: " Care guide ", namespace: "custom", key: "care_guide", type: "multi_line_text_field", validations: [{ name: "max", value: "500" }, { name: "junk", value: "1" }] });
    expect(parsed).toMatchObject({ name: "Care guide", description: null, storefrontAccess: true, pinned: false, validations: [{ name: "max", value: "500" }] });
    expect(definitionInputSchema.safeParse({ name: "x", namespace: "shopify", key: "ab", type: "boolean" }).success).toBe(false);
    expect(definitionInputSchema.safeParse({ name: "x", namespace: "custom", key: "ab", type: "list.boolean" }).success).toBe(false);
  });
  it("parses a metaobject definition", () => {
    const parsed = metaobjectDefinitionInputSchema.safeParse({ name: "Designer", type: "designer", displayNameKey: "name", fields: [{ key: "name", name: "Name", type: "single_line_text_field", required: true }] });
    expect(parsed.success).toBe(true);
    expect(metaobjectDefinitionInputSchema.safeParse({ name: "Designer", type: "designer", fields: [] }).success).toBe(false);
  });
});
