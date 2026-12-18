import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { supabaseConfig } from "@/lib/supabase/config";

// Pages anyone can reach without signing in.
const PUBLIC_PATHS = ["/", "/login", "/auth/callback", "/not-authorized"];

export async function middleware(request: NextRequest) {
  const { url, key } = supabaseConfig();
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-finance-request", request.nextUrl.pathname + request.nextUrl.search);
  let response = NextResponse.next({ request: { headers: requestHeaders } });
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        requestHeaders.set("cookie", request.headers.get("cookie") ?? "");
        response = NextResponse.next({ request: { headers: requestHeaders } });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  const path = request.nextUrl.pathname;
  const isPublic = path === "/auth/signout" || PUBLIC_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
  const maintenanceApi = path === "/api/progress" || path === "/api/maintenance" || path.startsWith("/api/maintenance/")
    || (path === "/api/reports/sidebar" && ["rule", "attempts"].includes(request.nextUrl.searchParams.get("kind") ?? ""));
  const needsMaintenance = path === "/progress" || path === "/discrepancy-reports" || path === "/documentation" || path === "/documentation/index.html" || maintenanceApi;
  const isReportApi = maintenanceApi || path.startsWith("/api/reports/") || path.startsWith("/api/periods") || path === "/api/ledger-update";

  // Protected routes require both live session validation and the current allowlist role.
  // Run them together; getSession() alone must never authorize a request.
  const [{ data: { user } }, access, maintenance] = await Promise.all([
    supabase.auth.getUser(),
    isPublic ? Promise.resolve(null) : supabase.rpc("current_app_role"),
    needsMaintenance ? supabase.rpc("can_view_maintenance") : Promise.resolve(null),
  ]);

  if (!user) {
    if (isPublic) return response;
    if (isReportApi) return NextResponse.json({ error: "Sign in to load reports." }, { status: 401 });
    const login = request.nextUrl.clone();
    login.pathname = "/";
    login.search = "";
    return NextResponse.redirect(login);
  }

  if (isPublic) return response;

  // Signed in with Microsoft/email is not enough: the user must be on the allowlist.
  if (access?.error || !access?.data || (needsMaintenance && (maintenance?.error || maintenance?.data !== true))) {
    if (isReportApi) return NextResponse.json({ error: "You do not have access to reports." }, { status: 403 });
    const denied = request.nextUrl.clone();
    denied.pathname = "/not-authorized";
    denied.search = "";
    return NextResponse.redirect(denied);
  }

  const tab = path === "/progress" ? request.nextUrl.searchParams.get("tab") : null;
  if (tab === "discrepancy" || tab === "ledger-discrepancy") {
    const destination = request.nextUrl.clone();
    destination.pathname = "/discrepancy-reports";
    if (tab === "ledger-discrepancy") destination.searchParams.set("tab", "ledger");
    else destination.searchParams.delete("tab");
    const redirect = NextResponse.redirect(destination);
    response.cookies.getAll().forEach(cookie => redirect.cookies.set(cookie));
    return redirect;
  }

  return response;
}

export const config = {
  regions: ["pdx1"],
  matcher: ["/((?!_next/static|_next/image|favicon.ico|documentation/.*\\.(?:js|css|woff2|txt)$|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
