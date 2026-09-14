import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { COUNTRIES, countryName } from "@/lib/countries";
import { findProvince, provinceLabel, provincesFor } from "@/lib/provinces";
import { formatAddressLines, type AddressInput } from "@/server/modules/orders/core";

type Tx = Prisma.TransactionClient;

/** How many addresses one customer can keep in a store's address book (the same limit as in the admin). */
export const MAX_CUSTOMER_ADDRESSES = 100;

export type CustomerAddressView = {
  id: string;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  province: string | null;
  provinceCode: string | null;
  country: string | null;
  countryCode: string | null;
  zip: string | null;
  phone: string | null;
  isDefault: boolean;
  /** display lines, e.g. ["Ada Lovelace", "12 Market St", "Springfield IL 62701", "United States"] */
  lines: string[];
};

const KNOWN_COUNTRIES = new Set(COUNTRIES.map((c) => c.code));

/**
 * Check an address (already parsed with addressInputSchema) against the country list and, where the
 * country has one, its states/provinces; fills in the country name and the canonical province.
 */
export function normalizeCustomerAddress(input: AddressInput): { ok: true; data: AddressInput } | { ok: false; fieldErrors: Record<string, string[]> } {
  const countryCode = input.countryCode.toUpperCase();
  if (!KNOWN_COUNTRIES.has(countryCode)) return { ok: false, fieldErrors: { countryCode: ["Choose a country"] } };
  const base = { ...input, countryCode, country: countryName(countryCode) };
  if (!provincesFor(countryCode)) return { ok: true, data: { ...base, provinceCode: null, province: input.province ?? null } };
  const match = findProvince(countryCode, input.provinceCode) ?? findProvince(countryCode, input.province);
  if (!match) return { ok: false, fieldErrors: { provinceCode: [`Select a ${provinceLabel(countryCode).toLowerCase()}`] } };
  return { ok: true, data: { ...base, provinceCode: match.code, province: match.name } };
}

/** The customer's address book, default address first. */
export async function listCustomerAddresses(storeId: string, customerId: string): Promise<CustomerAddressView[]> {
  const [customer, rows] = await Promise.all([
    db.customer.findFirst({ where: { id: customerId, storeId }, select: { defaultAddressId: true } }),
    db.customerAddress.findMany({ where: { storeId, customerId }, orderBy: { createdAt: "asc" } }),
  ]);
  if (!customer) return [];
  const views = rows.map((a) => ({
    id: a.id,
    firstName: a.firstName,
    lastName: a.lastName,
    company: a.company,
    address1: a.address1,
    address2: a.address2,
    city: a.city,
    province: a.province,
    provinceCode: a.provinceCode,
    country: a.country,
    countryCode: a.countryCode,
    zip: a.zip,
    phone: a.phone,
    isDefault: a.id === customer.defaultAddressId,
    lines: formatAddressLines(a),
  }));
  return [...views.filter((a) => a.isDefault), ...views.filter((a) => !a.isDefault)];
}

async function ownCustomer(tx: Tx, storeId: string, customerId: string) {
  const customer = await tx.customer.findFirst({ where: { id: customerId, storeId }, select: { id: true, defaultAddressId: true } });
  if (!customer) throw new UserError("Your account couldn't be found. Log in again.");
  return customer;
}

async function ownAddress(tx: Tx, storeId: string, customerId: string, addressId: string) {
  const address = await tx.customerAddress.findFirst({ where: { id: addressId, storeId, customerId }, select: { id: true } });
  if (!address) throw new UserError("This address no longer exists.");
  return address;
}

/** Add an address; the first one (or one marked so) becomes the default. Returns its id. */
export async function createCustomerAddress(storeId: string, customerId: string, input: AddressInput, makeDefault: boolean) {
  return db.$transaction(async (tx) => {
    const customer = await ownCustomer(tx, storeId, customerId);
    const count = await tx.customerAddress.count({ where: { storeId, customerId } });
    if (count >= MAX_CUSTOMER_ADDRESSES) throw new UserError(`You can save up to ${MAX_CUSTOMER_ADDRESSES} addresses. Delete one to add another.`);
    const address = await tx.customerAddress.create({ data: { ...input, storeId, customerId } });
    if (makeDefault || !customer.defaultAddressId) await tx.customer.update({ where: { id: customer.id, storeId }, data: { defaultAddressId: address.id } });
    return address.id;
  });
}

export async function updateCustomerAddress(storeId: string, customerId: string, addressId: string, input: AddressInput, makeDefault: boolean) {
  await db.$transaction(async (tx) => {
    const customer = await ownCustomer(tx, storeId, customerId);
    await ownAddress(tx, storeId, customerId, addressId);
    await tx.customerAddress.update({ where: { id: addressId, storeId, customerId }, data: { ...input } });
    if (makeDefault && customer.defaultAddressId !== addressId) await tx.customer.update({ where: { id: customer.id, storeId }, data: { defaultAddressId: addressId } });
  });
}

/** Delete an address; when it was the default, the newest remaining one takes over (as in the admin). */
export async function deleteCustomerAddress(storeId: string, customerId: string, addressId: string) {
  await db.$transaction(async (tx) => {
    const customer = await ownCustomer(tx, storeId, customerId);
    await ownAddress(tx, storeId, customerId, addressId);
    await tx.customerAddress.delete({ where: { id: addressId, storeId, customerId } });
    if (customer.defaultAddressId === addressId) {
      const next = await tx.customerAddress.findFirst({ where: { storeId, customerId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true } });
      await tx.customer.update({ where: { id: customer.id, storeId }, data: { defaultAddressId: next?.id ?? null } });
    }
  });
}

export async function setDefaultCustomerAddress(storeId: string, customerId: string, addressId: string) {
  await db.$transaction(async (tx) => {
    const customer = await ownCustomer(tx, storeId, customerId);
    await ownAddress(tx, storeId, customerId, addressId);
    await tx.customer.update({ where: { id: customer.id, storeId }, data: { defaultAddressId: addressId } });
  });
}
