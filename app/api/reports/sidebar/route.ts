import { reportUser } from "@/lib/reports/report-session";
import { readAccountSidebar, readRuleSidebar } from "@/lib/reports/sidebar-large-server";
import { readBoundedSidebar } from "@/lib/reports/sidebar-bounded-server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const started = performance.now();
  const json = (data: unknown, status = 200) => Response.json(data, { status, headers: {
    "Cache-Control": "private, no-store", "Server-Timing": `sidebar;dur=${(performance.now() - started).toFixed(1)}`,
  } });
  try { await reportUser(); }
  catch { return json({ error: "Sign in to load sidebar records." }, 401); }
  const params = new URL(request.url).searchParams, kind = params.get("kind");
  try {
    if (kind === "account") return json(await readAccountSidebar(params));
    if (kind === "rule" || kind === "attempts") return json(await readRuleSidebar(params));
    if (["journal", "statement", "payment", "review"].includes(kind ?? "")) return json(await readBoundedSidebar(params));
    return json({ error: "Choose a valid sidebar." }, 400);
  } catch (error) {
    if (error instanceof RangeError) return json({ error: error.message }, 400);
    return json({ error: "Sidebar records could not be loaded. Try again." }, 503);
  }
}
