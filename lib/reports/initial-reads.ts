import { GET as report } from "@/app/api/reports/data/route";
import { GET as periods } from "@/app/api/periods/route";
import { GET as progress } from "@/app/api/progress/route";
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
    urls = [maintenance && params.get("tab") === "issues" ? "/api/maintenance/issues" : "/api/progress?page=1"];
  } else if (page.pathname === "/periods") {
    const { month, range } = initialPeriod(params, todayChicago());
    const tab = params.get("tab") === "amount-adjustments" ? "amount-adjustments" : params.has("review") ? "pending" : "posted";
    urls = [periodDataRequest({ from: month, to: monthEnd(month) }, range, tab, 1, "pending")];
  } else if (page.pathname === "/reconciliation") {
    const account = params.get("account");
    urls = [`/api/reports/reconciliation?${account
      ? new URLSearchParams({ view: "draft", account })
      : new URLSearchParams({ view: "overview", historyAccount: params.get("historyAccount") ?? "", page: String(Number(params.get("historyPage")) || 1) })}`];
  }
  const handlers: Record<string, (request: Request) => Promise<Response>> = {
    "/api/reports/data": report, "/api/periods": periods, "/api/progress": progress,
    "/api/maintenance/issues": issues, "/api/reports/reconciliation": reconciliation,
  };
  return urls.map(url => ({ url, result: handlers[new URL(url, page).pathname](new Request(new URL(url, page)))
    .then(async response => ({ status: response.status, data: response.ok ? await response.json() : null }))
    .catch(() => ({ status: 503, data: null })) }));
}
