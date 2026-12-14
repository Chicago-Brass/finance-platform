import { cleanDate, todayChicago } from "@/lib/dates";
import { ledgerRead, reportUser } from "@/lib/reports/report-session";

const headers = { "Cache-Control": "private, no-store" };
const reply = (body: object, status = 200) => Response.json(body, { status, headers });
const views = new Set(["runs", "day", "failures", "rules", "run", "rule", "rule-journals", "failure", "calls"]);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export async function GET(request: Request) {
  try { await reportUser(); }
  catch { return reply({ error: "Sign in to view monitoring." }, 401); }
  const params = new URL(request.url).searchParams;
  const view = params.get("view") ?? "runs", key = params.get("key") ?? "", filter = params.get("filter") ?? "";
  const to = params.get("to") ?? todayChicago(), from = params.get("from") ?? to;
  const offset = Number(params.get("offset") ?? 0);
  if (!views.has(view) || cleanDate(from, "") !== from || cleanDate(to, "") !== to ||
      !from || !to || Date.parse(to) - Date.parse(from) > 365 * 86400000 || from > to ||
      !Number.isInteger(offset) || offset < 0 || offset > 50000 || filter.length > 80 || key.length > 80 ||
      (["run", "failure", "calls"].includes(view) && !uuid.test(key))) return reply({ error: "Invalid monitoring filters." }, 400);
  try {
    const result = await ledgerRead(async client => client.rpc("read_maintenance_monitor", {
      p_view: view, p_from: from, p_to: to, p_key: key, p_offset: offset, p_filter: filter,
    }));
    if (result.error) return reply({ error: "Monitoring data is unavailable." }, result.error.code === "42501" ? 403 : 503);
    return reply(result.data);
  } catch { return reply({ error: "Monitoring data is unavailable." }, 503); }
}

export async function PATCH(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return reply({ error: "Use the Maintenance page." }, 403);
  try { await reportUser(); }
  catch { return reply({ error: "Sign in to resolve a failure." }, 401); }
  const input = await request.json().catch(() => null);
  if (!input || typeof input.id !== "string" || !uuid.test(input.id) || typeof input.resolved !== "boolean" ||
      typeof input.note !== "string" || input.note.length > 1000 || (input.resolved && !input.note.trim()) ||
      typeof input.seen !== "string" || !Number.isFinite(Date.parse(input.seen))) return reply({ error: "Invalid resolution." }, 400);
  try {
    const { error } = await ledgerRead(async client => client.rpc("set_monitor_failure_resolution", {
      p_id: input.id, p_resolved: input.resolved, p_note: input.note, p_seen: input.seen,
    }));
    if (!error) return reply({ ok: true });
    if (error.code === "40001") return reply({ error: "The failure changed. Refresh and try again." }, 409);
    if (error.code === "42501") return reply({ error: "Only administrators can change resolution." }, 403);
  } catch { /* Return only a safe failure message. */ }
  return reply({ error: "Resolution could not be saved." }, 503);
}
