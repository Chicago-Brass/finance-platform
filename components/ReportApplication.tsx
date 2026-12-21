"use client";

import { useEffect } from "react";
import type { ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { parseReportScreen, REPORT_PATHS } from "@/lib/reports/report-routes";
import type { ReportScreen } from "@/lib/reports/report-routes";
import type { TbRow, TChartRow, getGeneralLedger, getLedgerContext } from "@/lib/reports/ledger";
import { supportsDelivered } from "@/lib/reports/statement-data";
import type { BalanceSheetData, IncomeStatementData } from "@/lib/reports/statement-data";
import { IncomeStatementWorkspace, BalanceSheetWorkspace } from "./StatementWorkspace";
import { TrialBalanceWorkspace, GeneralLedgerWorkspace, PostingRulesWorkspace } from "./LedgerWorkspaces";
import { useReportQuery } from "./ReportData";
import type { ReportQuery } from "./ReportData";
import { useReportPath } from "./ReportNavigation";
import { MaintenanceMonitoring } from "./MaintenanceMonitoring";
import { ExpenseIssues } from "./ExpenseIssues";
import { PeriodManagement } from "./PeriodManagement";
import { ReconciliationWorkspace } from "./ReconciliationWorkspace";

type LedgerData = Awaited<ReturnType<typeof getGeneralLedger>>;
const TITLES = { income: "Income Statement", balance: "Balance Sheet", trial: "Trial Balance", ledger: "General Ledger", rules: "T-Chart" };

/** The destination shell renders from the URL; financial data arrives afterward through JSON. */
export function ReportApplication({ children, maintenance = false, canViewOriginal = false, canViewMaintenance = true }: { children: ReactNode; maintenance?: boolean; canViewOriginal?: boolean; canViewMaintenance?: boolean }) {
  const pathname = useReportPath(), params = useSearchParams();
  useEffect(() => {
    const title = pathname === "/reconciliation" ? "Reconciliation" : pathname === "/periods" ? "Periods"
      : pathname === "/progress" ? "Maintenance" : null;
    if (title) document.title = `${title} - Chicago Brass Finance`;
  }, [pathname]);
  if (pathname === "/reconciliation") return <ReconciliationWorkspace />;
  if (pathname === "/progress" && !canViewMaintenance) return <p role="alert">You do not have access to Maintenance.</p>;
  if (pathname === "/progress") return maintenance && params.get("tab") === "issues"
    ? <ExpenseIssues /> : <MaintenanceMonitoring />;
  if (pathname === "/periods") return <PeriodManagement />;
  const screen = Object.values(REPORT_PATHS).some(path => path === pathname)
    ? parseReportScreen(pathname, Object.fromEntries(params)) : null;
  return screen ? <ActiveReport canViewOriginal={canViewOriginal} key={pathname} screen={screen} /> : children;
}

function ActiveReport({ screen, canViewOriginal }: { canViewOriginal: boolean; screen: ReportScreen }) {
  const blocked = screen.kind === "income" && !canViewOriginal && !supportsDelivered(screen.options);
  const query = useReportQuery<unknown>(blocked ? null : screen.request);
  const context = useReportQuery<Awaited<ReturnType<typeof getLedgerContext>>>(screen.kind === "ledger" ? screen.contextRequest : null);
  useEffect(() => {
    document.title = `${TITLES[screen.kind]} · Chicago Brass Finance`;
  }, [screen.kind]);
  switch (screen.kind) {
    case "income": return <IncomeStatementWorkspace canViewOriginal={canViewOriginal} options={screen.options} data={query as ReportQuery<IncomeStatementData>} />;
    case "balance": return <BalanceSheetWorkspace options={screen.options} data={query as ReportQuery<BalanceSheetData>} />;
    case "trial": return <TrialBalanceWorkspace asOf={screen.options.asOf} branch={screen.options.branch} data={query as ReportQuery<TbRow[]>} />;
    case "ledger": return <GeneralLedgerWorkspace options={screen.options} entryNumber={screen.entryNumber} data={query as ReportQuery<LedgerData>}
      countData={{ ...context, data: context.data?.total }} accountData={{ ...context, data: context.data?.accounts }} categoryData={{ ...context, data: context.data?.categories }} />;
    case "rules": return <PostingRulesWorkspace data={query as ReportQuery<TChartRow[]>} />;
  }
}
