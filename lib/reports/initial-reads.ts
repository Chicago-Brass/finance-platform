import { reportRequests } from "./report-requests";
import { GET as journal } from "@/app/api/reports/journal-entry/route";
import { GET as report } from "@/app/api/reports/data/route";
import { GET as periods } from "@/app/api/periods/route";
import { GET as monitoring } from "@/app/api/maintenance/route";
import { GET as discrepancy } from "@/app/api/maintenance/discrepancy/route";
import { GET as issues } from "@/app/api/maintenance/issues/route";
import { GET as reconciliation } from "@/app/api/reports/reconciliation/route";
import type { InitialReportRead } from "./report-data-client";

/** Start the same authenticated GET handlers inside the page request, without a browser round trip. */
export function initialReportReads(path: string, maintenance: boolean): InitialReportRead[] {
  const urls = reportRequests(path, maintenance);
  const handlers: Record<string, (request: Request) => Promise<Response>> = {
    "/api/reports/data": report, "/api/reports/journal-entry": journal, "/api/periods": periods, "/api/maintenance": monitoring,
    "/api/maintenance/issues": issues, "/api/maintenance/discrepancy": discrepancy, "/api/reports/reconciliation": reconciliation,
  };
  return urls.map(url => ({ url, result: handlers[new URL(url, "https://finance.internal").pathname](new Request(new URL(url, "https://finance.internal")))
    .then(async response => ({ status: response.status, data: response.ok ? await response.json() : null }))
    .catch(() => ({ status: 503, data: null })) }));
}
