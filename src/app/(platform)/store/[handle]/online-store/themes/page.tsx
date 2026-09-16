import Link from "next/link";
import { ExternalLink, Paintbrush } from "lucide-react";
import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { listThemes } from "@/server/modules/theme/editor";
import { AdminPage, Card } from "@/components/admin/page";
import { StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { ThemeLibrary } from "./theme-library";
import { storefrontUrl } from "@/lib/hosts";
import { shortDateLabel } from "@/lib/dates";

export const metadata = { title: "Themes" };

export default suspended(async function ThemesPage({ params }: PageProps<"/store/[handle]/online-store/themes">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { content: ["read"] });
  const [themes, canWrite] = await Promise.all([
    listThemes(store.id),
    requireStore(handle, { content: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  const live = themes.find((t) => t.role === "MAIN");
  const draftSince = live?.draftUpdatedAt ?? null;
  const row = (t: (typeof themes)[number]) => ({ id: t.id, name: t.name, role: t.role, version: t.version, updated: shortDateLabel(t.updatedAt, store.ianaTimezone), hasDraft: t.hasDraft });
  return (
    <AdminPage
      title="Themes"
      actions={
        <Button asChild variant="outline" size="sm">
          <a href={storefrontUrl(handle)} target="_blank" rel="noreferrer">
            <ExternalLink className="size-4" /> View your store
          </a>
        </Button>
      }
    >
      {live && (
        <Card padded={false}>
          <div className="grid gap-4 p-4 sm:grid-cols-[240px_1fr]">
            <div className="grid aspect-[4/3] place-items-center rounded-lg bg-gradient-to-br from-neutral-100 to-neutral-300">
              <Paintbrush className="size-8 text-neutral-500" />
            </div>
            <div className="flex flex-col justify-between gap-4">
              <div>
                <p className="flex items-center gap-2 text-base font-semibold">
                  {live.name} <StatusBadge tone="success">Current theme</StatusBadge>
                </p>
                <p className="mt-1 text-[13px] text-[var(--p-text-subdued)]">
                  Version {live.version} · Last published {shortDateLabel(live.updatedAt, store.ianaTimezone)}
                </p>
                {draftSince && (
                  <p className="mt-2 text-[13px]">
                    <StatusBadge tone="warning">Unpublished changes</StatusBadge>{" "}
                    <span className="text-[var(--p-text-subdued)]">saved {shortDateLabel(draftSince, store.ianaTimezone)}</span>
                  </p>
                )}
              </div>
              <div className="flex gap-2">
                <Button asChild>
                  <Link href={`/store/${handle}/online-store/themes/${live.id}`}>Customize</Link>
                </Button>
              </div>
            </div>
          </div>
        </Card>
      )}
      <ThemeLibrary
        handle={handle}
        canWrite={canWrite}
        live={live ? row(live) : null}
        others={themes.filter((t) => t.role !== "MAIN").map(row)}
      />
    </AdminPage>
  );
});
