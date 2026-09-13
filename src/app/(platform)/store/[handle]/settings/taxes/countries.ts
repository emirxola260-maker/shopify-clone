/**
 * ISO 3166-1 alpha-2 country codes (plus XK, Kosovo), the codes checkout addresses carry.
 * Plain module so both the server actions and the dialogs can check a code the same way.
 * Intl.DisplayNames alone is not enough: it also names aliases and groupings ("UK", "EU", "DD")
 * that no address ever uses, so a rate saved under them would silently never apply.
 */
const CODES =
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ " +
  "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR " +
  "GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP " +
  "KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT " +
  "MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW " +
  "SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG " +
  "UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW";

const COUNTRY_CODES: ReadonlySet<string> = new Set(CODES.split(" "));

/** Common look-alikes that are not address codes, with the code to use instead. */
const USE_INSTEAD: Record<string, string> = { UK: "GB for the United Kingdom", EL: "GR for Greece", EU: "each member country's code" };

export const isCountryCode = (code: string) => COUNTRY_CODES.has(code);

/** Why `code` (already trimmed and upper-cased) is not a usable country code, or null when it is. */
export function countryCodeProblem(code: string): string | null {
  if (code === "") return "Enter a country code";
  if (!/^[A-Z]{2}$/.test(code)) return "Use a 2-letter country code, e.g. US, GB, DE";
  if (USE_INSTEAD[code]) return `Use ${USE_INSTEAD[code]}`;
  return isCountryCode(code) ? null : `${code} isn't a country code. Use a 2-letter ISO code, e.g. US, GB, DE`;
}
