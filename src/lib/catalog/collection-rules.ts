/**
 * Smart (automated) collection rule evaluation — Shopify CollectionRuleSet semantics.
 * Pure: evaluates a product snapshot against rules. Money conditions are minor units.
 */
export type RuleColumn =
  | "IS_PRICE_REDUCED"
  | "PRODUCT_CATEGORY_ID"
  | "PRODUCT_METAFIELD_DEFINITION"
  | "TAG"
  | "TITLE"
  | "TYPE"
  | "VARIANT_COMPARE_AT_PRICE"
  | "VARIANT_INVENTORY"
  | "VARIANT_METAFIELD_DEFINITION"
  | "VARIANT_PRICE"
  | "VARIANT_TITLE"
  | "VARIANT_WEIGHT"
  | "VENDOR";

export type RuleRelation =
  | "CONTAINS"
  | "ENDS_WITH"
  | "EQUALS"
  | "GREATER_THAN"
  | "IS_NOT_SET"
  | "IS_SET"
  | "LESS_THAN"
  | "NOT_CONTAINS"
  | "NOT_EQUALS"
  | "STARTS_WITH";

export type Rule = { column: RuleColumn; relation: RuleRelation; condition: string };

export type ProductSnapshot = {
  title: string;
  productType: string;
  vendor: string;
  tags: string[];
  category?: string | null;
  variants: { title: string; price: number; compareAtPrice: number | null; weightGrams: number; inventory: number }[];
};

/** Which relations each column accepts (mirrors the Shopify admin rule builder). */
export const RELATIONS_FOR: Record<RuleColumn, RuleRelation[]> = {
  TITLE: ["EQUALS", "NOT_EQUALS", "STARTS_WITH", "ENDS_WITH", "CONTAINS", "NOT_CONTAINS"],
  TYPE: ["EQUALS", "NOT_EQUALS", "STARTS_WITH", "ENDS_WITH", "CONTAINS", "NOT_CONTAINS"],
  VENDOR: ["EQUALS", "NOT_EQUALS", "STARTS_WITH", "ENDS_WITH", "CONTAINS", "NOT_CONTAINS"],
  VARIANT_TITLE: ["EQUALS", "NOT_EQUALS", "STARTS_WITH", "ENDS_WITH", "CONTAINS", "NOT_CONTAINS"],
  TAG: ["EQUALS"],
  PRODUCT_CATEGORY_ID: ["EQUALS", "NOT_EQUALS"],
  VARIANT_PRICE: ["EQUALS", "NOT_EQUALS", "GREATER_THAN", "LESS_THAN"],
  VARIANT_COMPARE_AT_PRICE: ["EQUALS", "NOT_EQUALS", "GREATER_THAN", "LESS_THAN", "IS_SET", "IS_NOT_SET"],
  VARIANT_WEIGHT: ["EQUALS", "NOT_EQUALS", "GREATER_THAN", "LESS_THAN"],
  VARIANT_INVENTORY: ["EQUALS", "GREATER_THAN", "LESS_THAN"],
  IS_PRICE_REDUCED: ["IS_SET", "IS_NOT_SET"],
  PRODUCT_METAFIELD_DEFINITION: ["EQUALS"],
  VARIANT_METAFIELD_DEFINITION: ["EQUALS"],
};

export const COLUMN_LABELS: Record<RuleColumn, string> = {
  TITLE: "Title",
  TYPE: "Type",
  VENDOR: "Vendor",
  TAG: "Tag",
  PRODUCT_CATEGORY_ID: "Category",
  VARIANT_PRICE: "Price",
  VARIANT_COMPARE_AT_PRICE: "Compare-at price",
  VARIANT_WEIGHT: "Weight",
  VARIANT_INVENTORY: "Inventory stock",
  VARIANT_TITLE: "Variant's title",
  IS_PRICE_REDUCED: "Price reduced",
  PRODUCT_METAFIELD_DEFINITION: "Product metafield",
  VARIANT_METAFIELD_DEFINITION: "Variant metafield",
};

export const RELATION_LABELS: Record<RuleRelation, string> = {
  EQUALS: "is equal to",
  NOT_EQUALS: "is not equal to",
  STARTS_WITH: "starts with",
  ENDS_WITH: "ends with",
  CONTAINS: "contains",
  NOT_CONTAINS: "does not contain",
  GREATER_THAN: "is greater than",
  LESS_THAN: "is less than",
  IS_SET: "is not empty",
  IS_NOT_SET: "is empty",
};

/** Columns whose condition is a money amount entered in major units in the admin. */
export const MONEY_COLUMNS = new Set<RuleColumn>(["VARIANT_PRICE", "VARIANT_COMPARE_AT_PRICE"]);

function textMatch(value: string, relation: RuleRelation, condition: string): boolean {
  const a = value.toLowerCase();
  const b = condition.toLowerCase();
  switch (relation) {
    case "EQUALS":
      return a === b;
    case "NOT_EQUALS":
      return a !== b;
    case "STARTS_WITH":
      return a.startsWith(b);
    case "ENDS_WITH":
      return a.endsWith(b);
    case "CONTAINS":
      return a.includes(b);
    case "NOT_CONTAINS":
      return !a.includes(b);
    case "IS_SET":
      return a.length > 0;
    case "IS_NOT_SET":
      return a.length === 0;
    default:
      return false;
  }
}

function numberMatch(value: number, relation: RuleRelation, condition: string): boolean {
  const n = Number(condition);
  if (!Number.isFinite(n)) return false;
  switch (relation) {
    case "EQUALS":
      return value === n;
    case "NOT_EQUALS":
      return value !== n;
    case "GREATER_THAN":
      return value > n;
    case "LESS_THAN":
      return value < n;
    default:
      return false;
  }
}

export function ruleMatches(p: ProductSnapshot, rule: Rule): boolean {
  const { column, relation, condition } = rule;
  switch (column) {
    case "TITLE":
      return textMatch(p.title, relation, condition);
    case "TYPE":
      return textMatch(p.productType, relation, condition);
    case "VENDOR":
      return textMatch(p.vendor, relation, condition);
    case "PRODUCT_CATEGORY_ID":
      return textMatch(p.category ?? "", relation, condition);
    case "TAG":
      // Shopify: tag rules are exact (case-insensitive) matches against any tag
      return p.tags.some((t) => t.toLowerCase() === condition.toLowerCase());
    case "VARIANT_TITLE":
      return p.variants.some((v) => textMatch(v.title, relation, condition));
    case "VARIANT_PRICE":
      return p.variants.some((v) => numberMatch(v.price, relation, condition));
    case "VARIANT_WEIGHT":
      return p.variants.some((v) => numberMatch(v.weightGrams, relation, condition));
    case "VARIANT_INVENTORY":
      return p.variants.some((v) => numberMatch(v.inventory, relation, condition));
    case "VARIANT_COMPARE_AT_PRICE":
      if (relation === "IS_SET") return p.variants.some((v) => v.compareAtPrice != null);
      if (relation === "IS_NOT_SET") return p.variants.some((v) => v.compareAtPrice == null);
      return p.variants.some((v) => v.compareAtPrice != null && numberMatch(v.compareAtPrice, relation, condition));
    case "IS_PRICE_REDUCED": {
      const reduced = p.variants.some((v) => v.compareAtPrice != null && v.compareAtPrice > v.price);
      return relation === "IS_SET" ? reduced : !reduced;
    }
    default:
      // metafield rules are resolved by the service layer (needs metafield values)
      return false;
  }
}

/** appliedDisjunctively=true → product matches ANY rule; false → ALL rules. No rules → no products. */
export function productMatchesRuleSet(p: ProductSnapshot, rules: Rule[], appliedDisjunctively: boolean): boolean {
  if (rules.length === 0) return false;
  return appliedDisjunctively ? rules.some((r) => ruleMatches(p, r)) : rules.every((r) => ruleMatches(p, r));
}
