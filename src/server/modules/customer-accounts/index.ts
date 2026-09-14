/**
 * Storefront customer accounts: the session → customer link, order history, address book and
 * profile. Every function is scoped by store and takes the customer from the session, never from
 * the client.
 */
export {
  endCustomerSession,
  getCustomerAccountsSetting,
  getStorefrontCustomer,
  recordCustomerLogin,
  storeForRequestHost,
  type CustomerResolution,
  type LoginOutcome,
} from "./session";
export { CUSTOMER_ORDERS_PAGE_SIZE, listCustomerOrders, type CustomerOrderRow } from "./orders";
export {
  MAX_CUSTOMER_ADDRESSES,
  createCustomerAddress,
  deleteCustomerAddress,
  listCustomerAddresses,
  normalizeCustomerAddress,
  setDefaultCustomerAddress,
  updateCustomerAddress,
  type CustomerAddressView,
} from "./addresses";
export { acceptsEmailMarketing, customerProfileSchema, updateCustomerProfile, type CustomerProfileInput } from "./profile";
