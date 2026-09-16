import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { getMemberPermissions } from "@/server/modules/staff";
import { can } from "@/server/modules/staff/roles";
import { listTokens, SCOPE_CHOICES, scopesFromMatrix } from "@/server/modules/api-tokens";
import { API_VERSIONS } from "@/server/api/http";
import { platformUrl } from "@/lib/hosts";
import { suspended } from "@/components/suspended";
import { TokensManager, type TokenView } from "./tokens-manager";

export const metadata = { title: "Apps and API" };

export default suspended(async function AppsSettingsPage({ params }: PageProps<"/store/[handle]/settings/apps">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const [tokens, permissions, canWrite] = await Promise.all([
    listTokens(store.id),
    getMemberPermissions(handle),
    requireStore(handle, { settings: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);

  const rows: TokenView[] = tokens.map((t) => ({
    id: t.id,
    kind: t.kind,
    name: t.name,
    masked: t.masked,
    scopes: t.scopes,
    scopeSummary: t.scopeSummary,
    createdByName: t.createdByName,
    lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
    expiresAt: t.expiresAt?.toISOString() ?? null,
    createdAt: t.createdAt.toISOString(),
    status: t.status,
  }));

  return (
    <TokensManager
      handle={handle}
      tokens={rows}
      canWrite={canWrite && can(permissions, "settings", "write")}
      /* only what this member holds themselves can be ticked; the server checks it again */
      grantable={scopesFromMatrix(permissions)}
      choices={SCOPE_CHOICES}
      adminBaseUrl={platformUrl(`/api/admin/${API_VERSIONS[0]}`)}
      storefrontBaseUrl={platformUrl(`/api/storefront/${API_VERSIONS[0]}`)}
      apiVersion={API_VERSIONS[0]}
    />
  );
});
