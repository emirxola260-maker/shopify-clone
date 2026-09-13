import { Suspense } from "react";
import { SettingsNav } from "./settings-nav";

export default function SettingsLayout({ children, params }: LayoutProps<"/store/[handle]/settings">) {
  return (
    <div className="mx-auto grid w-full max-w-6xl gap-6 px-4 py-5 sm:px-6 md:grid-cols-[220px_1fr]">
      <Suspense fallback={null}>
        <SettingsNavLoader params={params} />
      </Suspense>
      <div className="min-w-0 [&>div]:max-w-none [&>div]:px-0 [&>div]:py-0">{children}</div>
    </div>
  );
}

async function SettingsNavLoader({ params }: Pick<LayoutProps<"/store/[handle]/settings">, "params">) {
  const { handle } = await params;
  return <SettingsNav handle={handle} />;
}
