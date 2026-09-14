import { Suspense } from "react";
import { getNavAccess } from "@/server/modules/staff";
import { SettingsNav } from "./settings-nav";

export default function SettingsLayout({ children, params }: LayoutProps<"/store/[handle]/settings">) {
  return (
    <div className="mx-auto grid w-full max-w-6xl gap-6 px-4 py-5 sm:px-6 md:grid-cols-[220px_1fr]">
      <Suspense fallback={null}>
        <SettingsNavLoader params={params} />
      </Suspense>
      {/* strip the page wrapper's own padding, but not the fixed SaveBar (role="region") that renders next to it */}
      <div className="min-w-0 [&>div:not([role=region])]:max-w-none [&>div:not([role=region])]:px-0 [&>div:not([role=region])]:py-0">{children}</div>
    </div>
  );
}

async function SettingsNavLoader({ params }: Pick<LayoutProps<"/store/[handle]/settings">, "params">) {
  const { handle } = await params;
  const access = await getNavAccess(handle).catch(() => undefined);
  return <SettingsNav handle={handle} initialAccess={access} />;
}
