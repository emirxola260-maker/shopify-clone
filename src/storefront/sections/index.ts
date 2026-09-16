import { layoutSections } from "./layout-sections";
import { homeSections } from "./home-sections";
import { productSections } from "./product-sections";
import { collectionSections } from "./collection-sections";
import { miscSections } from "./misc-sections";
import { contentSections } from "./content-sections";
import type { SectionDefinition } from "./types";

/** Every section type the Meridian theme can render. */
export const SECTIONS: Record<string, SectionDefinition> = {
  ...layoutSections,
  ...homeSections,
  ...productSections,
  ...collectionSections,
  ...miscSections,
  ...contentSections,
};

export const SECTION_SCHEMAS = Object.fromEntries(Object.entries(SECTIONS).map(([k, v]) => [k, v.schema]));
