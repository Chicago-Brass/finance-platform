import { GET as journal } from "@/app/api/reports/journal-entry/route";
import { GET as report } from "@/app/api/reports/data/route";
import { GET as periods } from "@/app/api/periods/route";
import { GET as monitoring } from "@/app/api/maintenance/route";
import { monitoringRequest, monitoringScope } from "@/lib/maintenance/query";
import { GET as issues } from "@/app/api/maintenance/issues/route";
import { GET as reconciliation } from "@/app/api/reports/reconciliation/route";
import { todayChicago } from "@/lib/dates";
import { initialPeriod, monthEnd, periodDataRequest } from "@/lib/periods/ranges";
import { parseReportScreen, REPORT_PATHS } from "./report-routes";
import type { InitialReportRead } from "./report-data-client";

/** Start the same authenticated GET handlers inside the page request, without a browser round trip. */
export function initialReportReads(path: string, maintenance: boolean): InitialReportRead[] {
  const page = new URL(path, "https://finance.internal"), params = page.searchParams;
  let urls: string[] = [];
  if (Object.values(REPORT_PATHS).some(value => value === page.pathname)) {
    const screen = parseReportScreen(page.pathname, Object.fromEntries(params));
    urls = screen.kind === "ledger" ? [screen.request, screen.contextRequest] : [screen.request];
  } else if (page.pathname === "/progress") {
    const { view, range } = monitoringScope(params);
    urls = [maintenance && params.get("tab") === "issues" ? "/api/maintenance/issues" : monitoringRequest(view, range)];
  } else if (page.pathname === "/periods") {
    const { month, range } = initialPeriod(params, todayChicago());
    const tab = params.get("tab") === "amount-adjustments" ? "amount-adjustments" : params.has("review") ? "pending" : "posted";
    urls = [periodDataRequest({ from: month, to: monthEnd(month) }, range, tab, 1, "pending")];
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
  const handlers: Record<string, (request: Request) => Promise<Response>> = {
    "/api/reports/data": report, "/api/reports/journal-entry": journal, "/api/periods": periods, "/api/maintenance": monitoring,
    "/api/maintenance/issues": issues, "/api/reports/reconciliation": reconciliation,
  };
  return urls.map(url => ({ url, result: handlers[new URL(url, page).pathname](new Request(new URL(url, page)))
    .then(async response => ({ status: response.status, data: response.ok ? await response.json() : null }))
    .catch(() => ({ status: 503, data: null })) }));
}
