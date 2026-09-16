import "server-only";

/**
 * Vercel Domains API, used only when this deployment is configured for it (VERCEL_PROJECT_ID and
 * VERCEL_API_TOKEN). Without those — local development, or a host that isn't Vercel — connecting a
 * domain still works: the DNS records the merchant is shown are checked directly instead.
 */

const API = "https://api.vercel.com";

export const vercelConfigured = () => Boolean(process.env.VERCEL_PROJECT_ID && process.env.VERCEL_API_TOKEN);

type VercelDomain = { name: string; verified?: boolean; verification?: { type: string; domain: string; value: string; reason?: string }[] };
type VercelConfig = { misconfigured?: boolean };

function url(path: string) {
  const team = process.env.VERCEL_TEAM_ID;
  return `${API}${path}${team ? `${path.includes("?") ? "&" : "?"}teamId=${team}` : ""}`;
}

async function call<T>(path: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; error: string; status: number }> {
  let res: Response;
  try {
    res = await fetch(url(path), {
      ...init,
      headers: { "content-type": "application/json", authorization: `Bearer ${process.env.VERCEL_API_TOKEN}`, ...(init?.headers ?? {}) },
      cache: "no-store",
      // a merchant is waiting on this: give up rather than hold the page open
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { ok: false as const, error: "Vercel didn't answer. Try again in a moment.", status: 0 };
  }
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  if (!res.ok) return { ok: false, error: body.error?.message ?? `Vercel returned ${res.status}`, status: res.status };
  return { ok: true, data: body as T };
}

/** Add the domain to the project. A domain already on the project counts as added. */
export async function addToVercel(host: string) {
  const res = await call<VercelDomain>(`/v10/projects/${process.env.VERCEL_PROJECT_ID}/domains`, { method: "POST", body: JSON.stringify({ name: host }) });
  if (!res.ok && res.status !== 409) return res;
  return { ok: true as const, data: res.ok ? res.data : ({ name: host } as VercelDomain) };
}

export async function removeFromVercel(host: string) {
  return call<unknown>(`/v9/projects/${process.env.VERCEL_PROJECT_ID}/domains/${encodeURIComponent(host)}`, { method: "DELETE" });
}

/** Ask Vercel to check the domain now, and report whether it is serving traffic. */
export async function checkVercel(host: string): Promise<{ verified: boolean; misconfigured: boolean; note: string | null }> {
  const verify = await call<VercelDomain>(`/v9/projects/${process.env.VERCEL_PROJECT_ID}/domains/${encodeURIComponent(host)}/verify`, { method: "POST" });
  const read = verify.ok ? verify : await call<VercelDomain>(`/v9/projects/${process.env.VERCEL_PROJECT_ID}/domains/${encodeURIComponent(host)}`);
  const domain = read.ok ? read.data : null;
  const config = await call<VercelConfig>(`/v6/domains/${encodeURIComponent(host)}/config`);
  const misconfigured = config.ok ? Boolean(config.data.misconfigured) : true;
  return {
    verified: Boolean(domain?.verified) && !misconfigured,
    misconfigured,
    note: verify.ok ? null : verify.error,
  };
}
