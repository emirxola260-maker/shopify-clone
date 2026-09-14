import * as z from "zod";

/** Settings › Policies: every policy a store can publish, in the order the page lists them. */
export const POLICY_TYPES = [
  "REFUND_POLICY",
  "PRIVACY_POLICY",
  "TERMS_OF_SERVICE",
  "SHIPPING_POLICY",
  "CONTACT_INFORMATION",
  "TERMS_OF_SALE",
  "LEGAL_NOTICE",
  "SUBSCRIPTION_POLICY",
] as const;
export type PolicyType = (typeof POLICY_TYPES)[number];

export const POLICY_INFO: Record<PolicyType, { title: string; help: string }> = {
  REFUND_POLICY: { title: "Return and refund policy", help: "How long customers have to return items, what condition they must be in and how refunds are paid." },
  PRIVACY_POLICY: { title: "Privacy policy", help: "What personal information the store collects, why, and who it is shared with." },
  TERMS_OF_SERVICE: { title: "Terms of service", help: "The rules customers agree to when they use the store." },
  SHIPPING_POLICY: { title: "Shipping policy", help: "Processing times, where you ship and what delivery costs." },
  CONTACT_INFORMATION: { title: "Contact information", help: "How customers can reach the business. Some countries require this to be published." },
  TERMS_OF_SALE: { title: "Terms of sale", help: "Conditions that apply to purchases, such as pricing errors and payment terms." },
  LEGAL_NOTICE: { title: "Legal notice", help: "Company registration and legal details, required in some countries." },
  SUBSCRIPTION_POLICY: { title: "Subscription policy", help: "Billing cycles, renewals and how to cancel, for stores that sell subscriptions." },
};

export const policiesFormSchema = z.object({
  policies: z
    .array(
      z.object({
        type: z.enum(POLICY_TYPES),
        title: z.string().trim().min(1, "Enter a title").max(255, "Use 255 characters or fewer"),
        body: z.string().max(200_000, "This policy is too long"),
      }),
    )
    .max(POLICY_TYPES.length),
});
export type PoliciesForm = z.infer<typeof policiesFormSchema>;

/** Starter text for an empty policy. Plain and short on purpose: merchants are expected to adapt it. */
export function policyTemplate(type: PolicyType, store: { name: string; email: string; address: string | null }) {
  const name = escapeHtml(store.name);
  const email = escapeHtml(store.email);
  switch (type) {
    case "REFUND_POLICY":
      return `<p>If you're not happy with your purchase, you can ask for a return within 30 days of receiving it. Items need to be unused and in their original packaging.</p><p>Write to <a href="mailto:${email}">${email}</a> to start a return. Once we receive and check the item, we'll refund the original payment method within 10 business days.</p><p>Gift cards, final-sale items and personalised products can't be returned.</p>`;
    case "PRIVACY_POLICY":
      return `<p>${name} uses the details you give us at checkout (name, email, phone and addresses) to deliver your order, send you updates about it and, if you agree, tell you about new products.</p><p>We share only what is needed with the companies that process payments and deliver parcels. We never sell your personal information.</p><p>To see, correct or delete the information we hold about you, write to <a href="mailto:${email}">${email}</a>.</p>`;
    case "TERMS_OF_SERVICE":
      return `<p>These terms apply when you visit or buy from ${name}. By using the store you accept them.</p><p>We try to describe products and prices accurately, but mistakes happen: if an item is listed at the wrong price, we may cancel the order and refund you. We may update these terms from time to time; the version published here applies.</p>`;
    case "SHIPPING_POLICY":
      return `<p>Orders are packed within 1–2 business days. Delivery options, costs and estimated arrival dates are shown at checkout before you pay.</p><p>You'll get an email with tracking details as soon as your order ships.</p>`;
    case "CONTACT_INFORMATION":
      return `<p><strong>${name}</strong></p>${store.address ? `<p>${escapeHtml(store.address)}</p>` : ""}<p>Email: <a href="mailto:${email}">${email}</a></p>`;
    case "TERMS_OF_SALE":
      return `<p>Prices include the taxes shown at checkout. Payment is taken when you place your order, or on delivery when you choose a manual payment method.</p><p>An order is accepted once we send the confirmation email.</p>`;
    case "LEGAL_NOTICE":
      return `<p><strong>${name}</strong></p><p>Company registration number: —</p><p>VAT number: —</p><p>Contact: <a href="mailto:${email}">${email}</a></p>`;
    case "SUBSCRIPTION_POLICY":
      return `<p>Subscriptions renew automatically at the end of each billing period at the price shown when you subscribed. You can cancel at any time before the next renewal by writing to <a href="mailto:${email}">${email}</a>.</p>`;
  }
}

function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
