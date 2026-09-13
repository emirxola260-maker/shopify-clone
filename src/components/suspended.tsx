import { Suspense, type ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Cache Components convention: a route's default export stays synchronous and
 * renders its dynamic body (params, searchParams, session, DB reads) inside its
 * own <Suspense>. This keeps navigations instant and lets the shell prerender.
 *
 *   export default suspended(async function ProductsPage({ params }) { ... });
 */
export function suspended<P extends object>(Body: (props: P) => Promise<ReactNode> | ReactNode, fallback: ReactNode = <PageSkeleton />) {
  function SuspendedRoute(props: P) {
    return (
      <Suspense fallback={fallback}>
        <Body {...props} />
      </Suspense>
    );
  }
  SuspendedRoute.displayName = `Suspended(${Body.name || "Route"})`;
  return SuspendedRoute;
}

export function PageSkeleton() {
  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 px-4 py-5 sm:px-6">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-40 w-full rounded-xl" />
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  );
}

export function CardSkeleton() {
  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <Skeleton className="h-80 w-full max-w-sm rounded-xl" />
    </div>
  );
}
