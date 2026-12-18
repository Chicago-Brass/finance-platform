import { headers } from "next/headers";
import { DiscrepancyReport } from "@/components/DiscrepancyReport";
import { ReportDataProvider } from "@/components/ReportData";
import { initialReportReads } from "@/lib/reports/initial-reads";
import { reportUser } from "@/lib/reports/report-session";

export const metadata = { title: "Discrepancy Reports - Chicago Brass Finance" };

export default async function DiscrepancyReportsPage() {
  const user = await reportUser();
  const path = (await headers()).get("x-finance-request") ?? "/discrepancy-reports";
  return <ReportDataProvider key={user.id} userId={user.id} initial={initialReportReads(path, true)}>
    <main className="discrepancy-page"><DiscrepancyReport /></main>
  </ReportDataProvider>;
}
