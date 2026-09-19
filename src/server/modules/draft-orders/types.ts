/**
 * Shapes shared by the draft order service and the admin editor. Types only (client-safe).
 */
import type { DraftAppliedDiscount, DraftShipping } from "./pricing";

export type DraftStatus = "OPEN" | "INVOICE_SENT" | "COMPLETED";

/** Address as edited in forms: every field a string ("" = empty). */
export type DraftAddressForm = {
  firstName: string;
  lastName: string;
  company: string;
  address1: string;
  address2: string;
  city: string;
  provinceCode: string;
  countryCode: string;
  zip: string;
  phone: string;
};

export type DraftEditorLine = {
  /** stable React key: the draft line id, or a client-made key for unsaved lines */
  key: string;
  /** saved draft line id (null until saved) */
  id: string | null;
  custom: boolean;
  variantId: string | null;
  productId: string | null;
  title: string;
  variantTitle: string | null;
  sku: string | null;
  imageUrl: string | null;
  unitPrice: number;
  quantity: number;
  taxable: boolean;
  requiresShipping: boolean;
  weightGrams: number;
  isGiftCard: boolean;
  collectionIds: string[];
  /** stock available across locations, null when not tracked */
  available: number | null;
  inventoryPolicy: "DENY" | "CONTINUE";
};

export type DraftCustomerSummary = {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  taxExempt: boolean;
  numberOfOrders: number;
  defaultAddress: DraftAddressForm | null;
};

export type DraftEditorState = {
  lines: DraftEditorLine[];
  customer: DraftCustomerSummary | null;
  /** contact email when no existing customer is selected (a customer is created at completion) */
  email: string;
  shippingAddress: DraftAddressForm | null;
  discount: DraftAppliedDiscount | null;
  shipping: DraftShipping | null;
  note: string;
  tags: string[];
  /** "YYYY-MM-DD" while the merchant is holding stock for this draft, null when it holds none */
  reserveInventoryUntil: string | null;
};

/** A product with its variants, as listed by the editor's product picker. */
export type DraftPickerProduct = {
  id: string;
  title: string;
  status: "ACTIVE" | "DRAFT" | "ARCHIVED";
  imageUrl: string | null;
  variants: {
    id: string;
    title: string | null;
    sku: string | null;
    price: number;
    taxable: boolean;
    requiresShipping: boolean;
    weightGrams: number;
    isGiftCard: boolean;
    collectionIds: string[];
    imageUrl: string | null;
    available: number | null;
    inventoryPolicy: "DENY" | "CONTINUE";
  }[];
};

export const emptyDraftAddress = (): DraftAddressForm => ({ firstName: "", lastName: "", company: "", address1: "", address2: "", city: "", provinceCode: "", countryCode: "", zip: "", phone: "" });

export const emptyDraftEditorState = (): DraftEditorState => ({ lines: [], customer: null, email: "", shippingAddress: null, discount: null, shipping: null, note: "", tags: [], reserveInventoryUntil: null });
