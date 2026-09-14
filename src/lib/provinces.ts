/**
 * First-level subdivisions for the countries whose addresses need one to be shipped and taxed
 * correctly: ISO 3166-2 codes without the country prefix ("IL", "ON", "NSW"). Static so server
 * and client render the same list. Other countries use a free-text region.
 */
export type Province = { code: string; name: string };

const parse = (raw: string): Province[] =>
  raw.split("|").map((entry) => {
    const space = entry.indexOf(" ");
    return { code: entry.slice(0, space), name: entry.slice(space + 1) };
  });

/** 50 states, the District of Columbia, the inhabited territories and the military "states". */
const US =
  "AL Alabama|AK Alaska|AZ Arizona|AR Arkansas|CA California|CO Colorado|CT Connecticut|DE Delaware|DC District of Columbia|FL Florida|GA Georgia|HI Hawaii|ID Idaho|IL Illinois|IN Indiana|IA Iowa|" +
  "KS Kansas|KY Kentucky|LA Louisiana|ME Maine|MD Maryland|MA Massachusetts|MI Michigan|MN Minnesota|MS Mississippi|MO Missouri|MT Montana|NE Nebraska|NV Nevada|NH New Hampshire|NJ New Jersey|" +
  "NM New Mexico|NY New York|NC North Carolina|ND North Dakota|OH Ohio|OK Oklahoma|OR Oregon|PA Pennsylvania|RI Rhode Island|SC South Carolina|SD South Dakota|TN Tennessee|TX Texas|UT Utah|" +
  "VT Vermont|VA Virginia|WA Washington|WV West Virginia|WI Wisconsin|WY Wyoming|AS American Samoa|GU Guam|MP Northern Mariana Islands|PR Puerto Rico|VI U.S. Virgin Islands|" +
  "UM U.S. Outlying Islands|AA Armed Forces Americas|AE Armed Forces Europe|AP Armed Forces Pacific";

/** 10 provinces and 3 territories. */
const CA =
  "AB Alberta|BC British Columbia|MB Manitoba|NB New Brunswick|NL Newfoundland and Labrador|NS Nova Scotia|ON Ontario|PE Prince Edward Island|QC Quebec|SK Saskatchewan|" +
  "NT Northwest Territories|NU Nunavut|YT Yukon";

/** 6 states and 2 mainland territories. */
const AU = "ACT Australian Capital Territory|NSW New South Wales|NT Northern Territory|QLD Queensland|SA South Australia|TAS Tasmania|VIC Victoria|WA Western Australia";

const LISTS: Record<string, { label: string; provinces: Province[] }> = {
  US: { label: "State", provinces: parse(US) },
  CA: { label: "Province", provinces: parse(CA) },
  AU: { label: "State/territory", provinces: parse(AU) },
};

/** The country's subdivisions, or null when addresses there use a free-text region. */
export function provincesFor(countryCode: string | null | undefined): Province[] | null {
  return (countryCode && LISTS[countryCode.toUpperCase()]?.provinces) || null;
}

/** What the country calls its subdivisions ("State", "Province"); "Region" elsewhere. */
export function provinceLabel(countryCode: string | null | undefined) {
  return (countryCode && LISTS[countryCode.toUpperCase()]?.label) || "Region";
}

/** "IL" → "Illinois"; null when the code isn't one of the country's subdivisions. */
export function provinceName(countryCode: string | null | undefined, code: string | null | undefined) {
  if (!code) return null;
  const upper = code.trim().toUpperCase();
  return provincesFor(countryCode)?.find((p) => p.code === upper)?.name ?? null;
}

/**
 * Match what a buyer typed or an older address stored ("il", "Illinois", "ILLINOIS") to one of the
 * country's subdivisions; null when it can't be matched or the country has no list.
 */
export function findProvince(countryCode: string | null | undefined, value: string | null | undefined): Province | null {
  const list = provincesFor(countryCode);
  const needle = value?.trim().toLowerCase();
  if (!list || !needle) return null;
  return list.find((p) => p.code.toLowerCase() === needle) ?? list.find((p) => p.name.toLowerCase() === needle) ?? null;
}
