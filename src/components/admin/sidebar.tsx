import { Suspense } from "react";
import { requireStoreOrRedirect } from "@/server/session";
import { getNavAccess } from "@/server/modules/staff/access";
import { AdminSidebarNav, ForbiddenNotice } from "@/app/(platform)/store/[handle]/settings/settings-nav";

/**
 * Store admin sidebar (server). Resolves once per request which sections the member can read,
 * from their role and the store's custom roles, and renders only those; the links themselves
 * are client components (active state follows the URL). Hiding a section is presentation only:
 * every page and action checks its own permission.
 */
export async function AdminSidebar({ handle }: { handle: string }) {
  await requireStoreOrRedirect(handle);
  const access = await getNavAccess(handle);
  return (
    <>
      <AdminSidebarNav handle={handle} access={access} />
      <Suspense fallback={null}>
        <ForbiddenNotice />
      </Suspense>
    </>
  );
}
