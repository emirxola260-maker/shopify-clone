import { NextResponse, type NextRequest } from "next/server";
import { classifyHost } from "@/lib/hosts";

/**
 * Host-based routing (Next 16 `proxy`, Node runtime). Every storefront request is
 * rewritten into the internal tree /sf/{mode}/{key}/..., so pages learn their link
 * prefix from params (cacheable) instead of reading request headers:
 *
 *   {handle}.ROOT_DOMAIN/x      → /sf/sub/{handle}/x       (links: /x)
 *   custom-domain.com/x         → /sf/domain/{host}/x      (links: /x)
 *   ROOT_DOMAIN/s/{handle}/x    → /sf/path/{handle}/x      (links: /s/{handle}/x)
 *   ROOT_DOMAIN/...             → platform (login, store picker, admin)
 *
 * The internal /sf tree is never reachable directly. /api, /_next and static files
 * are excluded by the matcher.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname === "/sf" || pathname.startsWith("/sf/")) {
    return new NextResponse("Not found", { status: 404 });
  }

  const host = classifyHost(request.headers.get("host"));

  if (host.kind === "platform") {
    const m = pathname.match(/^\/s\/([a-z0-9-]+)(\/.*)?$/);
    if (!m) return NextResponse.next();
    return rewrite(request, `/sf/path/${m[1]}${m[2] ?? ""}`);
  }

  const prefix = host.kind === "store-subdomain" ? `/sf/sub/${host.handle}` : `/sf/domain/${encodeURIComponent(host.host)}`;
  return rewrite(request, `${prefix}${pathname === "/" ? "" : pathname}`);
}

function rewrite(request: NextRequest, pathname: string) {
  const url = request.nextUrl.clone();
  url.pathname = pathname;
  // the address the visitor actually asked for, so a store on a custom domain can redirect to it
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-storefront-path", `${request.nextUrl.pathname}${request.nextUrl.search}`);
  return NextResponse.rewrite(url, { request: { headers: requestHeaders } });
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|.*\\.[\\w]+$).*)"],
};
