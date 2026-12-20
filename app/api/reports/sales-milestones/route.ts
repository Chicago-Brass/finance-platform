import { cleanDate } from "@/lib/dates";
import { rangeMonths } from "@/lib/reports/account-activity";
import { branchParam, NO_BRANCH, OVERHEAD_BRANCHES } from "@/lib/reports/branch";
import { ledgerRead, reportUser } from "@/lib/reports/report-session";
import { parseSidebarFilters } from "@/lib/reports/sidebar-records";
import { isDeliveredCost, isSalesMilestone } from "@/lib/reports/sales-milestones";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const pageSize = 100;

export async function GET(request: Request) {
  try { await reportUser(); }
  catch { return Response.json({ error: "Sign in to view sales milestones." }, { status: 401, headers }); }
  const params = new URL(request.url).searchParams;
  const milestone = params.get("milestone");
  const from = cleanDate(params.get("from") ?? undefined, "");
  const to = cleanDate(params.get("to") ?? undefined, "");
  const branch = branchParam(params.get("branch"));
  const after = params.get("after") ?? "0";
  const offset = Number(after);
  if (!isSalesMilestone(milestone) || !from || !to || from > to ||
      Date.parse(to) - Date.parse(from) > 3700 * 86400000 ||
      (params.has("branch") && !branch) || !/^\d+$/.test(after) || !Number.isSafeInteger(offset) || offset > 1_000_000) {
    return Response.json({ error: "Choose a valid sales milestone and period." }, { status: 400, headers });
  }
  try {
    const { query, month } = parseSidebarFilters(params);
    const options = { months: rangeMonths(from, to).map(item => ({ value: item.key, label: item.name })) };
    return await ledgerRead(async client => {
      const cost = isDeliveredCost(milestone);
      const source = cost
        ? client.from("delivered_cost_lines").select("record_id,event_date,branch,amount,line_id", { count: "exact" })
        : client.from("mta_sales_milestones").select("record_id,event_date,branch,amount", { count: "exact" }).eq("status", "active");
      let rows = source.eq("milestone", milestone).gte("event_date", from).lte("event_date", to);
      if (branch === NO_BRANCH) rows = rows.is("branch", null);
      else if (branch === "Overhead") rows = rows.in("branch", OVERHEAD_BRANCHES);
      else if (branch) rows = rows.eq("branch", branch);
      if (month) {
        const end = new Date(`${month}-01T00:00:00Z`);
        end.setUTCMonth(end.getUTCMonth() + 1);
        rows = rows.gte("event_date", `${month}-01`).lt("event_date", end.toISOString().slice(0, 10));
      }
      if (query) rows = rows.ilike("record_id", `%${query.replace(/[\\%_]/g, "\\$&")}%`);
      const { data, error, count } = await rows.order("event_date", { ascending: false }).order(cost ? "line_id" : "record_id")
        .range(offset, offset + pageSize - 1);
      if (error) throw error;
      const records = data ?? [], total = count ?? 0;
      return Response.json({ records, total, next: records.length && offset + records.length < total ? String(offset + records.length) : null,
        options, summary: {} }, { headers });
    });
  } catch (error) {
    if (error instanceof RangeError) return Response.json({ error: "Choose valid sidebar filters." }, { status: 400, headers });
    return Response.json({ error: "Sales records could not be loaded." }, { status: 503, headers });
  }
}
