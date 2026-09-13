import { Construction } from "lucide-react";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";

/** Placeholder for admin sections scheduled in a later build phase. */
export function ComingSoon({ title, phase }: { title: string; phase: number }) {
  return (
    <AdminPage title={title}>
      <Card padded={false}>
        <EmptyState
          heading={`${title} is coming in Phase ${phase}`}
          image={
            <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
              <Construction className="size-6 text-[var(--p-text-subdued)]" />
            </span>
          }
        >
          This section is part of a later phase of the build. The navigation is already in its final shape.
        </EmptyState>
      </Card>
    </AdminPage>
  );
}

const PHASES: Record<string, number> = {
  "gift-cards": 3, drafts: 2, abandoned: 2, segments: 3, metaobjects: 5, reports: 3,
  themes: 4, blogs: 4, pages: 4, preferences: 4,
  plan: 5, billing: 5, users: 3, payments: 2, checkout: 2, "customer-accounts": 3, shipping: 2, taxes: 2, markets: 5,
  domains: 4, notifications: 3, "custom-data": 3, languages: 5, policies: 3, activity: 3,
};
export const phaseFor = (slug: string) => PHASES[slug] ?? 4;
export const titleFor = (slug: string) => slug.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
