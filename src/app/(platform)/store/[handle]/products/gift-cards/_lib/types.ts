import type { GiftCardState } from "./format";

/** What issuing returns: the full code (shown once), and where the email went when one was sent. */
export type IssuedGiftCard = { id: string; code: string; lastCharacters: string; sentTo: string | null };

/** A customer in the gift card customer picker. */
export type PickerCustomer = { id: string; name: string; email: string | null };

/** One row of the gift cards index (labels are computed on the server in the store's time zone). */
export type GiftCardRow = {
  id: string;
  code: string;
  state: GiftCardState;
  customer: string | null;
  recipient: string | null;
  issued: string;
  issuedTitle: string;
  expires: string | null;
  initialValue: number;
  balance: number;
  currency: string;
};

/** A gift card product on the index page. */
export type GiftCardProductRow = {
  id: string;
  title: string;
  status: "ACTIVE" | "DRAFT" | "ARCHIVED";
  denominations: string[];
  imageUrl: string | null;
  imageAlt: string | null;
  storefrontUrl: string | null;
};
