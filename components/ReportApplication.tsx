"use client";

import { useEffect } from "react";
import type { ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { parseReportScreen, REPORT_PATHS } from "@/lib/reports/report-routes";
import type { ReportScreen } from "@/lib/reports/report-routes";
import type { TbRow, TChartRow, getGeneralLedger, getLedgerContext } from "@/lib/reports/ledger";
import type { BalanceSheetData, IncomeStatementData } from "@/lib/reports/statement-data";
import { IncomeStatementWorkspace, BalanceSheetWorkspace } from "./StatementWorkspace";
import { TrialBalanceWorkspace, GeneralLedgerWorkspace, PostingRulesWorkspace } from "./LedgerWorkspaces";
import { useReportQuery } from "./ReportData";
import type { ReportQuery } from "./ReportData";
import { useReportPath } from "./ReportNavigation";
import { MaintenanceMonitoring } from "./MaintenanceMonitoring";
import { DiscrepancyReport } from "./DiscrepancyReport";
import { ExpenseIssues } from "./ExpenseIssues";
import { PeriodManagement } from "./PeriodManagement";
import { ReconciliationWorkspace } from "./ReconciliationWorkspace";

type LedgerData = Awaited<ReturnType<typeof getGeneralLedger>>;
const TITLES = { income: "Income Statement", balance: "Balance Sheet", trial: "Trial Balance", ledger: "General Ledger", rules: "T-Chart" };

/** The destination shell renders from the URL; financial data arrives afterward through JSON. */
export function ReportApplication({ children, maintenance = false, canViewMaintenance = true }: { children: ReactNode; maintenance?: boolean; canViewMaintenance?: boolean }) {
  const pathname = useReportPath(), params = useSearchParams();
  useEffect(() => {
    const title = pathname === "/reconciliation" ? "Reconciliation" : pathname === "/periods" ? "Periods"
      : pathname === "/progress" ? "Maintenance" : null;
    if (title) document.title = `${title} - Chicago Brass Finance`;
  }, [pathname]);
  if (pathname === "/reconciliation") return <ReconciliationWorkspace />;
  if (pathname === "/progress" && !canViewMaintenance) return <p role="alert">You do not have access to Maintenance.</p>;
  if (pathname === "/progress" && params.get("tab") === "discrepancy") return <DiscrepancyReport key="airtable" />;
  if (pathname === "/progress" && params.get("tab") === "ledger-discrepancy") return <DiscrepancyReport key="ledger" ledger />;
  if (pathname === "/progress") return maintenance && params.get("tab") === "issues"
    ? <ExpenseIssues /> : <MaintenanceMonitoring />;
  if (pathname === "/periods") return <PeriodManagement />;
  const screen = Object.values(REPORT_PATHS).some(path => path === pathname)
    ? parseReportScreen(pathname, Object.fromEntries(params)) : null;
  return screen ? <ActiveReport key={pathname} screen={screen} /> : children;
}

function ActiveReport({ screen }: { screen: ReportScreen }) {
  const query = useReportQuery<unknown>(screen.request);
  const context = useReportQuery<Awaited<ReturnType<typeof getLedgerContext>>>(screen.kind === "ledger" ? screen.contextRequest : null);
  useEffect(() => {
    document.title = `${TITLES[screen.kind]} · Chicago Brass Finance`;
  }, [screen.kind]);
  switch (screen.kind) {
    case "income": return <IncomeStatementWorkspace options={screen.options} data={query as ReportQuery<IncomeStatementData>} />;
    case "balance": return <BalanceSheetWorkspace options={screen.options} data={query as ReportQuery<BalanceSheetData>} />;
    case "trial": return <TrialBalanceWorkspace asOf={screen.options.asOf} branch={screen.options.branch} data={query as ReportQuery<TbRow[]>} />;
    case "ledger": return <GeneralLedgerWorkspace options={screen.options} entryNumber={screen.entryNumber} data={query as ReportQuery<LedgerData>}
      countData={{ ...context, data: context.data?.total }} accountData={{ ...context, data: context.data?.accounts }} categoryData={{ ...context, data: context.data?.categories }} />;
    case "rules": return <PostingRulesWorkspace data={query as ReportQuery<TChartRow[]>} />;
  }
}
