"use client";

import { Button } from "./Button";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { branchLabel } from "@/lib/reports/branch";
import { startOfYear } from "@/lib/dates";
import { formatDate, monthEnd, monthStart } from "@/lib/reports/report-utils";
import { buildBalanceSheetView, buildIncomeStatementView, supportsDelivered } from "@/lib/reports/statement-data";
import type { BalanceGrain, BalanceSheetData, IncomeBasis, IncomeGrain, IncomeStatementData } from "@/lib/reports/statement-data";
import type { IncomeStatementOptions } from "@/lib/reports/income-statement";
import type { BalanceSheetOptions } from "@/lib/reports/balance-sheet";
import type { Report } from "@/lib/reports/types";
import { LOGO_DATA_URI, LOGO_HEIGHT, LOGO_WIDTH } from "@/lib/reports/logo";
import { BranchFilter } from "./BranchFilter";
import { BalanceSheetFilters } from "./BalanceSheetFilters";
import { ReportFilters } from "./ReportFilters";
import { ReportDisplayControls, ReportExportButtons, ReportView, useReportDisplay } from "./ReportView";
import type { ReportDisplayState } from "./ReportView";
import { useReportNavigate, ReportDataBoundary } from "./ReportNavigation";
import { ReportDataPanel } from "./ReportDataPanel";
import type { ReportQuery } from "./ReportData";
import { ReportPageHeader } from "./ReportPageHeader";
import { ReportViewControls } from "./ReportViewControls";
import { useDrawerUrl } from "./useDrawerUrl";
import { FilterBar, SegmentedControl } from "./FilterControls";
import "./statement-controls.css";

const INCOME_GRAINS: { value: IncomeGrain; label: string }[] = [{ value: "month", label: "Monthly" }, { value: "quarter", label: "Quarterly" }, { value: "year", label: "Annual" }];
const BALANCE_GRAINS: { value: BalanceGrain; label: string }[] = [{ value: "single", label: "As of" }, ...INCOME_GRAINS];

/** Mode changes use the already loaded data window; history keeps shareable URLs without a read. */
function useStatementView<G extends string>(initialGrain: G, initialSummary: boolean) {
  const [view, setView] = useState({ grain: initialGrain, summary: initialSummary });
  useEffect(() => setView({ grain: initialGrain, summary: initialSummary }), [initialGrain, initialSummary]);
  const update = (changes: Partial<typeof view>) => {
    const next = { ...view, ...changes };
    setView(next);
    const params = new URLSearchParams(window.location.search);
    params.set("grain", next.grain);
    params.set("layout", next.summary ? "summary" : "detail");
    window.history.replaceState(null, "", `?${params}`);
  };
  return { ...view, onGrain: (grain: G) => update({ grain }), onSummary: (summary: boolean) => update({ summary }) };
}

function ResolvedExports<T>({ data, build, display }: { data: T; build: (data: T) => Report; display: ReportDisplayState }) {
  const report = useMemo(() => build(data), [data, build]);
  return <ReportExportButtons report={report} display={display} />;
}

function ExportArea<T>({ data, build, display }: { data: ReportQuery<T>; build: (data: T) => Report; display: ReportDisplayState }) {
  return <div className="report-exports no-print" aria-label="Export report">
    {data.pending || data.error || data.data === undefined ? <ReportExportButtons /> : <ReportDataBoundary resetKey={data.data} fallback={<ReportExportButtons />}><ResolvedExports data={data.data} build={build} display={display} /></ReportDataBoundary>}
  </div>;
}

function StatementShell({ title, period, branch, basis, controls, exports, data, display, children }: {
  title: string; period: string; branch?: string; basis?: string; controls: ReactNode; exports: ReactNode; data: ReportQuery<unknown>; display: ReportDisplayState; children: ReactNode;
}) {
  const params = useSearchParams(), navigate = useReportNavigate();
  const resetBasis = !!basis && !!params?.get("basis");
  function reset() {
    display.setQuery("");
    if (!branch && !resetBasis) return;
    const next = new URLSearchParams(params);
    next.delete("branch");
    if (resetBasis) next.delete("basis");
    navigate(`?${next}`);
  }
  return <article className="report-page statement-page">
    <ReportPageHeader title={title} period={period} actions={exports}
      description={`Chicago Brass Inc. - ${branchLabel(branch)} / ${basis ?? "Accrual basis"} / USD`}
      printLogo={
        // eslint-disable-next-line @next/next/no-img-element
        <img className="print-logo" src={LOGO_DATA_URI} width={LOGO_WIDTH} height={LOGO_HEIGHT} alt="Chicago Brass" />
      }
    />
    <FilterBar mobileSummary={<>{period}<small>{branchLabel(branch)} · {display.viewLabel} · {display.summary ? "Summary" : "Details"}{!display.summary && display.query.trim() && ` · "${display.query.trim()}"`}</small></>} className="statement-control-bar no-print" label={`${title} controls`}>
      {controls}
      <Button className="control-reset" disabled={!branch && !resetBasis && (display.summary || (!display.query && display.collapsed.size === 0))} onClick={reset}>Reset</Button>
    </FilterBar>
    <ReportDataPanel query={data} analytics>{children}</ReportDataPanel>
  </article>;
}

export function IncomeStatementWorkspace({ data, options: initial, canViewOriginal = false }: { canViewOriginal?: boolean; data: ReportQuery<IncomeStatementData>; options: IncomeStatementOptions }) {
  const { params, update } = useDrawerUrl();
  const available = supportsDelivered(initial);
  const requested = params.get("basis");
  const basis: IncomeBasis = canViewOriginal && (!available || requested === "original")
    ? "Original" : requested === "converted" ? "Converted" : "Delivered";
  const blocked = !available && !canViewOriginal;
  const view = useStatementView(initial.grain, initial.summary);
  const display = useReportDisplay(view.summary, `${basis} · ${INCOME_GRAINS.find(item => item.value === view.grain)!.label}`);
  const options = { ...initial, grain: view.grain, summary: view.summary };
  const build = useCallback((value: IncomeStatementData) => buildIncomeStatementView(value, view.grain, view.summary, basis).report, [view.grain, view.summary, basis]);
  return <StatementShell title="Income Statement" basis={basis} branch={initial.branch} period={`${formatDate(monthStart(initial.year, initial.from))} to ${formatDate(monthEnd(initial.toYear ?? initial.year, initial.to))}`} data={data} display={display}
    controls={<ReportDisplayControls display={display}><ReportFilters options={options} basis={basis === "Delivered" ? undefined : basis.toLowerCase()} />
      <BranchFilter value={options.branch} />
      <SegmentedControl<IncomeBasis> label="Basis" value={basis} disabled={!available}
        options={[{ value: "Delivered", label: "Delivered" }, { value: "Converted", label: "Converted" },
          ...(canViewOriginal ? [{ value: "Original" as const, label: "Original" }] : [])]}
        onChange={value => update({ basis: value === "Delivered" ? null : value.toLowerCase() }, true)} />
      {!available && <small>Delivered and Converted are available for 2026 only.</small>}
      <ReportViewControls grains={INCOME_GRAINS} {...view} /></ReportDisplayControls>}
    exports={blocked ? <ReportExportButtons /> : <ExportArea data={data} build={build} display={display} />}>
    {blocked ? <p role="status">Select a period within 2026.</p> : data.data && <IncomeData basis={basis} data={data.data} grain={view.grain} summary={view.summary} display={display} />}
  </StatementShell>;
}

function IncomeData({ data, grain, summary, display, basis }: { basis: IncomeBasis; data: IncomeStatementData; grain: IncomeGrain; summary: boolean; display: ReportDisplayState }) {
  const built = useMemo(() => buildIncomeStatementView(data, grain, summary, basis), [data, grain, summary, basis]);
  const drill = useMemo(() => ({ mode: "period" as const, from: monthStart(data.year, data.from), to: monthEnd(data.toYear ?? data.year, data.to), branch: data.branch }), [data.year, data.from, data.to, data.toYear, data.branch]);
  return <ReportView report={built.report} analytics={built.analytics} drill={drill} display={display} />;
}

export function BalanceSheetWorkspace({ data, options: initial }: { data: ReportQuery<BalanceSheetData>; options: BalanceSheetOptions }) {
  const view = useStatementView(initial.grain, initial.summary), display = useReportDisplay(view.summary, BALANCE_GRAINS.find(item => item.value === view.grain)!.label);
  const options = { ...initial, grain: view.grain, summary: view.summary };
  const build = useCallback((value: BalanceSheetData) => buildBalanceSheetView(value, view.grain, view.summary).report, [view.grain, view.summary]);
  return <StatementShell title="Balance Sheet" branch={initial.branch} period={`As of ${formatDate(initial.asOf)}`} data={data} display={display}
    controls={<ReportDisplayControls display={display}><BalanceSheetFilters options={options} /><BranchFilter value={options.branch} /><ReportViewControls grains={BALANCE_GRAINS} {...view} /></ReportDisplayControls>}
    exports={<ExportArea data={data} build={build} display={display} />}>
    {data.data && <BalanceData data={data.data} grain={view.grain} summary={view.summary} display={display} />}
  </StatementShell>;
}

function BalanceData({ data, grain, summary, display }: { data: BalanceSheetData; grain: BalanceGrain; summary: boolean; display: ReportDisplayState }) {
  const built = useMemo(() => buildBalanceSheetView(data, grain, summary), [data, grain, summary]);
  const drill = useMemo(() => ({ mode: "balance" as const, from: startOfYear(data.asOf), to: data.asOf, branch: data.branch }), [data.asOf, data.branch]);
  return <ReportView report={built.report} analytics={built.analytics} drill={drill} display={display} />;
}
