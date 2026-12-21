import { monitoringRequest, monitoringScope } from "@/lib/maintenance/query";
import { todayChicago } from "@/lib/dates";
import { initialPeriod, monthEnd, periodDataRequest } from "@/lib/periods/ranges";
import { parseReportScreen, REPORT_PATHS } from "./report-routes";

/** Keep streamed, intent and interactive reads on identical private cache keys. */
export function reportRequests(path: string, maintenance: boolean): string[] {
  const page = new URL(path, "https://finance.internal"), params = page.searchParams;
  let urls: string[] = [];
  if (Object.values(REPORT_PATHS).some(value => value === page.pathname)) {
    const screen = parseReportScreen(page.pathname, Object.fromEntries(params));
    urls = screen.kind === "ledger" ? [screen.request, screen.contextRequest] : [screen.request];
  } else if (page.pathname === "/progress") {
    const { view, range } = monitoringScope(params);
    const tab = params.get("tab");
    urls = [maintenance && tab === "issues" ? "/api/maintenance/issues" : monitoringRequest(view, range)];
  } else if (page.pathname === "/discrepancy-reports") {
    const airtable = "/api/maintenance/discrepancy";
    const ledger = airtable + "?report=ledger";
    urls = params.get("tab") === "old-vercel" ? [airtable + "?report=old-vercel"]
      : params.get("tab") === "ledger" ? [ledger, airtable] : [airtable, ledger];
  } else if (page.pathname === "/periods") {
    const { month, range } = initialPeriod(params, todayChicago());
    const tab = params.get("tab") === "amount-adjustments" ? "amount-adjustments" : params.has("review") ? "pending" : "posted";
    urls = [periodDataRequest({ from: month, to: monthEnd(month) }, range, tab, 1)];
    const requestId = params.get("review");
    if (requestId && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId))
      urls.push(`/api/periods?${new URLSearchParams({ month, requestId })}`);
  } else if (page.pathname === "/reconciliation") {
    const account = params.get("account");
    urls = [`/api/reports/reconciliation?${account
      ? new URLSearchParams({ view: "draft", account })
      : new URLSearchParams({ view: "overview", historyAccount: params.get("historyAccount") ?? "", page: String(Number(params.get("historyPage")) || 1) })}`];
  }
  const entry = params.get("entry");
  if ((page.pathname === "/general-ledger" || (page.pathname === "/periods" && !params.has("review"))) &&
    entry && /^\d+$/.test(entry) && Number.isSafeInteger(Number(entry)) && Number(entry) > 0) {
    urls.push(`/api/reports/journal-entry?entry=${Number(entry)}`);
  }
  return urls;
}
