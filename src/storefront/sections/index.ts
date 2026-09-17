import { layoutSections } from "./layout-sections";
import { homeSections } from "./home-sections";
import { productSections } from "./product-sections";
import { reviewSections } from "./review-sections";
import { collectionSections } from "./collection-sections";
import { miscSections } from "./misc-sections";
import { contentSections } from "./content-sections";
import type { SectionDefinition } from "./types";
import type { SectionSchema } from "@/storefront/theme/types";

/** Every section type the Meridian theme can render. */
export const SECTIONS: Record<string, SectionDefinition> = {
  ...layoutSections,
  ...homeSections,
  ...productSections,
  ...reviewSections,
  ...collectionSections,
  ...miscSections,
  ...contentSections,
};

/** Schemas only — safe to hand to the theme editor, which runs in the browser. */
export const SECTION_SCHEMAS: Record<string, SectionSchema> = Object.fromEntries(Object.entries(SECTIONS).map(([k, v]) => [k, v.schema]));
