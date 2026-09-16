/**
 * ISO 4217 currencies a market may be displayed in (static, so the server and the client render the
 * same list). Deliberately not exhaustive: these are the currencies a personal store is plausibly
 * shown in, and the one thing that matters about each — its minor-unit digits — is decided by
 * minorUnitDigits() in src/lib/money.ts, which knows the zero- and three-decimal currencies.
 */
const RAW =
  "AED UAE Dirham|ARS Argentine Peso|AUD Australian Dollar|BGN Bulgarian Lev|BHD Bahraini Dinar|BRL Brazilian Real|CAD Canadian Dollar|CHF Swiss Franc|CLP Chilean Peso|CNY Chinese Yuan|COP Colombian Peso|CZK Czech Koruna|" +
  "DKK Danish Krone|EGP Egyptian Pound|EUR Euro|GBP British Pound|HKD Hong Kong Dollar|HUF Hungarian Forint|IDR Indonesian Rupiah|ILS Israeli New Shekel|INR Indian Rupee|ISK Icelandic Króna|JPY Japanese Yen|" +
  "KES Kenyan Shilling|KRW South Korean Won|KWD Kuwaiti Dinar|MAD Moroccan Dirham|MXN Mexican Peso|MYR Malaysian Ringgit|NGN Nigerian Naira|NOK Norwegian Krone|NZD New Zealand Dollar|PEN Peruvian Sol|PHP Philippine Peso|" +
  "PKR Pakistani Rupee|PLN Polish Złoty|QAR Qatari Riyal|RON Romanian Leu|RSD Serbian Dinar|SAR Saudi Riyal|SEK Swedish Krona|SGD Singapore Dollar|THB Thai Baht|TRY Turkish Lira|TWD New Taiwan Dollar|UAH Ukrainian Hryvnia|" +
  "USD US Dollar|VND Vietnamese Dong|ZAR South African Rand";

export const CURRENCIES: { code: string; name: string }[] = RAW.split("|").map((entry) => ({ code: entry.slice(0, 3), name: entry.slice(4) }));

const BY_CODE = new Map(CURRENCIES.map((c) => [c.code, c.name]));

export const currencyName = (code: string) => BY_CODE.get(code.toUpperCase()) ?? code.toUpperCase();

/** The store's own currency may be anything the merchant typed; it belongs in the list either way. */
export function currencyOptions(storeCurrency: string): { code: string; name: string }[] {
  const code = storeCurrency.toUpperCase();
  if (BY_CODE.has(code)) return CURRENCIES;
  return [{ code, name: code }, ...CURRENCIES];
}
