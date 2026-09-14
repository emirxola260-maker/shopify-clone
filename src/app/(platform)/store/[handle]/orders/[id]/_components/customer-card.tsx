import Link from "next/link";
import { Card } from "@/components/admin/page";
import type { CustomerView } from "./types";

/** Side card: customer, contact information, shipping and billing addresses (Shopify "Customer" card). */
export function CustomerCard({
  customer,
  contact,
  shippingAddress,
  billingAddress,
  billingSameAsShipping,
  requiresShipping,
}: {
  customer: CustomerView | null;
  contact: { email: string | null; phone: string | null };
  shippingAddress: string[];
  billingAddress: string[];
  billingSameAsShipping: boolean;
  requiresShipping: boolean;
}) {
  const email = customer?.email ?? contact.email;
  const phone = customer?.phone ?? contact.phone;
  return (
    <Card title="Customer">
      <div className="space-y-4 text-[13px]">
        {customer ? (
          <div>
            <Link href={customer.href} className="text-[var(--p-link)] hover:underline">
              {customer.name}
            </Link>
            <p className="text-[var(--p-text-subdued)]">
              {customer.ordersCount} order{customer.ordersCount === 1 ? "" : "s"}
            </p>
          </div>
        ) : (
          <p className="text-[var(--p-text-subdued)]">No customer</p>
        )}

        <Section title="Contact information">
          {email ? (
            <a href={`mailto:${email}`} className="block break-all text-[var(--p-link)] hover:underline">
              {email}
            </a>
          ) : (
            <p className="text-[var(--p-text-subdued)]">No email provided</p>
          )}
          {phone ? (
            <a href={`tel:${phone}`} className="block text-[var(--p-link)] hover:underline">
              {phone}
            </a>
          ) : (
            <p className="text-[var(--p-text-subdued)]">No phone number</p>
          )}
        </Section>

        <Section title="Shipping address">
          {shippingAddress.length ? <Address lines={shippingAddress} label="Shipping address" /> : <p className="text-[var(--p-text-subdued)]">{requiresShipping ? "No shipping address provided" : "No shipping required"}</p>}
        </Section>

        <Section title="Billing address">
          {billingSameAsShipping ? (
            <p className="text-[var(--p-text-subdued)]">Same as shipping address</p>
          ) : billingAddress.length ? (
            <Address lines={billingAddress} label="Billing address" />
          ) : (
            <p className="text-[var(--p-text-subdued)]">No billing address provided</p>
          )}
        </Section>
      </div>
    </Card>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="border-t border-[var(--p-border)] pt-3">
      <h3 className="mb-1 font-semibold">{title}</h3>
      {children}
    </div>
  );
}

function Address({ lines, label }: { lines: string[]; label: string }) {
  return (
    <address aria-label={label} className="not-italic">
      {lines.map((line, i) => (
        <div key={i}>{line}</div>
      ))}
    </address>
  );
}
