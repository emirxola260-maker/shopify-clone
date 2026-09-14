import Link from "next/link";
import { Card } from "@/components/admin/page";

type Conversion = {
  channel: string;
  landingSite: string | null;
  referringSite: string | null;
  ordinalLabel: string | null;
  /** the draft order this order was created from */
  draftOrder: { name: string; href: string } | null;
};

/** Side card: where the order came from (channel, source draft, landing page, referrer). */
export function ConversionCard({ conversion }: { conversion: Conversion }) {
  return (
    <Card title="Conversion summary">
      {conversion.ordinalLabel && <p className="mb-2 text-[13px]">{conversion.ordinalLabel}</p>}
      <dl className="space-y-2 text-[13px]">
        <Item label="Sales channel" value={conversion.channel} />
        {conversion.draftOrder && (
          <div>
            <dt className="text-[var(--p-text-subdued)]">Created from draft order</dt>
            <dd>
              <Link href={conversion.draftOrder.href} className="text-[var(--p-link)] hover:underline">
                {conversion.draftOrder.name}
              </Link>
            </dd>
          </div>
        )}
        <Item label="Landing page" value={conversion.landingSite} fallback="No landing page recorded" />
        <Item label="Referring site" value={conversion.referringSite} fallback="Direct or unknown" />
      </dl>
    </Card>
  );
}

function Item({ label, value, fallback }: { label: string; value: string | null; fallback?: string }) {
  return (
    <div>
      <dt className="text-[var(--p-text-subdued)]">{label}</dt>
      <dd className={value ? "break-all" : "text-[var(--p-text-subdued)]"}>{value || fallback}</dd>
    </div>
  );
}
