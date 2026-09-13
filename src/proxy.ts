import { NextResponse, type NextRequest } from "next/server";
import { classifyHost } from "@/lib/hosts";

/**
 * Host-based routing (Next 16 `proxy`, Node runtime).
 *  - {handle}.ROOT_DOMAIN  → rewrite to /s/{handle}/...
 *  - custom domain         → rewrite to /d/{host}/... (resolved to a store by the storefront layout)
 *  - ROOT_DOMAIN           → platform (login, store picker, admin) untouched
 * /api, /_next and static files are never rewritten (matcher).
 */
export function proxy(request: NextRequest) {
  const host = classifyHost(request.headers.get("host"));
  const { pathname, search } = request.nextUrl;

  if (host.kind === "platform") return NextResponse.next();

  // A storefront host must not expose platform routes.
  if (pathname.startsWith("/s/") || pathname.startsWith("/d/") || pathname.startsWith("/store/") || pathname === "/stores") {
    return NextResponse.next();
  }

  const prefix = host.kind === "store-subdomain" ? `/s/${host.handle}` : `/d/${host.host}`;
  const url = request.nextUrl.clone();
  url.pathname = `${prefix}${pathname === "/" ? "" : pathname}` || "/";
  url.search = search;
  return NextResponse.rewrite(url);
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|.*\\.[\\w]+$).*)"],
};
