"use client";

import { DataTable, ColumnHeader } from "./DataTable";
import { Button } from "./Button";
import { useMemo, useState } from "react";
import type { CSSProperties, Dispatch, ReactNode, SetStateAction } from "react";
import type { Report, ReportLine } from "@/lib/reports/types";
import type { ReportAnalytics as AnalyticsData } from "@/lib/reports/analytics";
import { formatReportAmount, formatPercent } from "@/lib/format";
import { downloadExcel } from "@/lib/reports/export-excel";
import type { DrillRange } from "@/lib/reports/account-activity";
import { CommitmentDrawer } from "./CommitmentDrawer";
import { SalesMilestoneDrawer } from "./SalesMilestoneDrawer";
import { AccountDrawer, AccountNavigation } from "./AccountDrawer";
import type { DrillTarget } from "./AccountDrawer";
import { ReportAnalytics } from "./ReportAnalytics";
import { useDrawerUrl } from "./useDrawerUrl";
import { ReportIcon } from "./ReportIcons";
import { SearchField } from "./FilterControls";

/** A section can collapse when its next row is nested inside it. */
export function collapsibleIds(lines: ReportLine[]) {
  const ids = new Set<string>();
  lines.forEach((line, index) => {
    if (line.kind === "section" && lines[index + 1]?.depth > line.depth) ids.add(line.id);
  });
  return ids;
}

export function visibleLines(lines: ReportLine[], collapsed: Set<string>) {
  const rows: ReportLine[] = [];
  let hideBelow: number | null = null;
  for (const line of lines) {
    if (hideBelow !== null) {
      if (line.depth > hideBelow) continue;
      hideBelow = null;
    }
    rows.push(line);
    if (line.kind === "section" && collapsed.has(line.id)) hideBelow = line.depth;
  }
  return rows;
}

export function filterReportLines(lines: ReportLine[], query: string) {
  const search = query.trim().toLocaleLowerCase();
  if (!search || !lines.some(line => line.accountCode)) return lines;
  return lines.filter(line => line.kind === "account" && `${line.accountCode ?? ""} ${line.label}`.toLocaleLowerCase().includes(search));
}

/** Account rows in report order, each labeled with its report section, for the drill-down drawer. */
export function drillTargets(report: Report): DrillTarget[] {
  let section = "";
  const targets: DrillTarget[] = [];
  for (const line of report.lines) {
    if (line.kind === "section") section = line.label;
    else if (line.accountCode || line.commitment || line.salesMilestone) targets.push({
      code: line.accountCode ?? line.id, label: line.label, context: section ? `${report.title} · ${section}` : report.title,
      ...(line.salesMilestone ? { salesMilestone: line.salesMilestone, total: line.values.total ?? line.values[report.columns[0].key] ?? 0 } : {}),
    });
  }
  return targets;
}

export type ReportDisplayState = {
  summary?: boolean;
  viewLabel: string;
  query: string;
  collapsed: Set<string>;
  setQuery: (query: string) => void;
  setCollapsed: Dispatch<SetStateAction<Set<string>>>;
};

export function useReportDisplay(summary: boolean, viewLabel: string): ReportDisplayState {
  const [query, setSearch] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  return { summary, viewLabel, query, collapsed, setQuery: value => { setSearch(value); setCollapsed(new Set()); }, setCollapsed };
}

/** Display controls stay in the page shell, even before financial data arrives. */
export function ReportDisplayControls({ display, children }: { display: ReportDisplayState; children?: ReactNode }) {
  const { query, setQuery, summary } = display;
  return <>
    <SearchField label="Search accounts" placeholder={summary ? "Search in Details" : "Name or account number"} value={summary ? "" : query} disabled={summary} onChange={setQuery} title={summary ? "Choose Details to search individual accounts." : undefined} />
    {children}
  </>;
}

export function reportRows(report: Report, display: Pick<ReportDisplayState, "summary" | "query" | "collapsed">) {
  if (display.summary) return report.lines;
  return visibleLines(filterReportLines(report.lines, display.query), display.collapsed);
}

export function statementExport(report: Report, display: ReportDisplayState) {
  const rows = reportRows(report, display);
  const search = !display.summary && display.query.trim();
  const note = search ? `Search "${search}" - matching accounts only, totals hidden.`
    : rows.length < report.lines.length ? "Sections collapsed. Totals include hidden accounts." : "";
  const context = [display.viewLabel, display.summary ? "Summary" : "Details", note].filter(Boolean).join(" · ");
  return { rows, context };
}

export function ReportExportButtons(props: { report: Report; display: ReportDisplayState } | { report?: undefined }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function save(format: "excel" | "pdf") {
    if (!props.report || busy) return;
    const { report, display } = props;
    const { rows, context } = statementExport(report, display);
    setError(false);
    try {
      if (format === "excel") return downloadExcel(report, rows, context);
      setBusy(true);
      const { downloadPdf } = await import("@/lib/reports/export-pdf");
      downloadPdf(report, rows, context);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return <>
    {error && <span role="alert">Export failed. Please retry.</span>}
    <Button disabled={!props.report || busy} onClick={() => save("excel")}><ReportIcon name="excel" />Export Excel</Button>
    <Button disabled={!props.report || busy} onClick={() => save("pdf")}><ReportIcon name="pdf" />{busy ? "Preparing PDF..." : "Export PDF"}</Button>
  </>;
}

/** Financial data panels only. Header and controls belong to the persistent workspace shell. */
export function ReportView({ report, analytics, drill, display }: {
  report: Report;
  analytics?: AnalyticsData;
  drill?: DrillRange;
  display: ReportDisplayState;
}) {
  const { params, update } = useDrawerUrl();
  const [showInsights, setShowInsights] = useState(false);
  const targets = useMemo(() => drill ? drillTargets(report) : [], [drill, report]);
  const targetsByCode = useMemo(() => {
    const byCode = new Map<string, DrillTarget>();
    for (const target of targets) if (!byCode.has(target.code)) byCode.set(target.code, target);
    return byCode;
  }, [targets]);
  // The commitment memo and an actual 131.100 GL row can coexist.
  const memo = report.lines.find(line => line.commitment)?.commitment;
  const memoOpen = !!memo && params.get("detailAccount") === "committed-memo";
  const drillTarget = targetsByCode.get(params.get("detailAccount") ?? "");
  const setDrillTarget = (target: DrillTarget | null) => {
    const period = target && drill ? drill.mode === "balance" ? { asof: drill.to }
      : { year: drill.from.slice(0, 4), toYear: drill.to.slice(0, 4) !== drill.from.slice(0, 4) ? drill.to.slice(0, 4) : null, from: Number(drill.from.slice(5, 7)), to: Number(drill.to.slice(5, 7)) } : {};
    update({ ...period, detailAccount: target?.code, detailQuery: null, detailMonth: null, detailOffset: null, detailSide: null, detailLineAccount: null, detailOutcome: null }, !target);
  };
  const { collapsed, setCollapsed, query, summary } = display;
  const canCollapse = useMemo(() => collapsibleIds(report.lines), [report.lines]);
  const hasAccounts = report.lines.some(line => line.accountCode);
  const searching = !summary && hasAccounts && query.trim() !== "";
  const rows = useMemo(() => reportRows(report, { summary, query, collapsed }), [report, summary, query, collapsed]);
  const matchingAccounts = rows.filter(line => line.kind === "account").length;
  const toggle = (id: string) => setCollapsed(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <div className="statement-results">
      {report.checks.some(check => !check.ok) && <div className="report-alerts" role="status">{report.checks.filter(check => !check.ok).map(check => <p className="check check-bad" key={check.label}>{check.label}: {check.detail}</p>)}</div>}
      <div className={`report-workspace${analytics ? " has-analytics" : ""}`}>
        <section className="statement-panel" aria-label={report.title}>
          <div className="table-wrap" tabIndex={0} role="region" aria-label={`${report.title} accounts`}>
            <DataTable className="fin-table">
              <colgroup><col className="col-label" />{report.columns.map(column => <col key={column.key} className={column.kind === "percent" ? "col-pct" : "col-amt"} />)}</colgroup>
              <thead><tr><ColumnHeader scope="col" className="label-cell">Account</ColumnHeader>{report.columns.map(column => <ColumnHeader key={column.key} aria-label={[column.label, column.sublabel].filter(Boolean).join(" ")} scope="col" className="num-cell"><span className="col-head">{column.label}{column.sublabel && <> <span className="col-sub">{column.sublabel}</span></>}</span></ColumnHeader>)}</tr></thead>
              <tbody>
                {searching && matchingAccounts === 0 && <tr><td colSpan={report.columns.length + 1} className="report-no-matches">No accounts match your search.</td></tr>}
                {rows.map(line => {
                  const isToggle = !summary && canCollapse.has(line.id), isCollapsed = collapsed.has(line.id);
                  const target = !drill || isToggle ? undefined : line.commitment
                    ? { code: line.id, label: line.label }
                    : targetsByCode.get(line.accountCode ?? line.id);
                  const drilled = line.commitment ? memoOpen : !!target && drillTarget?.code === target.code;
                  const summaryGroup = line.kind === "account" && line.id.startsWith("t-");
                  return <tr key={line.id} className={`row-${line.kind}${summaryGroup ? " row-summary-group" : ""}${line.spaceBefore ? " row-gap" : ""}${target ? " statement-account-row" : ""}${drilled ? " is-drilled" : ""}`} data-account={line.accountCode} onClick={target ? event => {
                    if (event.defaultPrevented || (event.target as Element).closest("button, a")) return;
                    const selection = window.getSelection();
                    if (selection?.toString() && selection.containsNode(event.currentTarget, true)) return;
                    event.currentTarget.querySelector("button")?.focus({ preventScroll: true });
                    setDrillTarget(target);
                  } : undefined}>
                    <th scope="row" className="label-cell statement-row-label" style={{ "--row-depth": searching ? 0 : line.depth } as CSSProperties}>
                      {isToggle ? <button type="button" className="row-toggle" aria-expanded={!isCollapsed} onClick={() => toggle(line.id)}><ReportIcon name={isCollapsed ? "chevronRight" : "chevronDown"} className="row-caret no-print" />{line.label}</button>
                        : target ? <button type="button" className="drill-trigger" aria-haspopup="dialog" aria-expanded={drilled} title={line.commitment ? "View contributing purchase orders" : `Open ${target.code} details`} onClick={() => setDrillTarget(target)}><span className="drill-trigger-label">{line.label}</span></button>
                        : line.label}
                    </th>
                    {report.columns.map(column => {
                      const value = line.values[column.key];
                      const text = line.kind === "section" ? "" : column.kind === "percent" ? formatPercent(value) : formatReportAmount(value);
                      return <td key={column.key} className={`num-cell${typeof value === "number" && value < 0 ? " neg" : ""}`}>{text}</td>;
                    })}
                  </tr>;
                })}
              </tbody>
            </DataTable>
          </div>
          <footer className="report-status">
            {!searching && report.checks.filter(check => check.ok).map(check => <span key={check.label} title={check.detail}><ReportIcon name="check" />{check.label}: {check.detail}</span>)}
            {searching && <span role="status">{matchingAccounts} matching {matchingAccounts === 1 ? "account" : "accounts"}. Only matching account rows are shown and exported.</span>}
          </footer>
        </section>
        {analytics && <>
          <button type="button" className="mobile-analytics-toggle" aria-expanded={showInsights} onClick={() => {
            if (!showInsights && params.get("analyticsHidden") === "1") update({ analyticsHidden: null }, true);
            setShowInsights(!showInsights);
          }}>{showInsights ? "Back to statement" : "View analytics"}<ReportIcon name="chevronRight" /></button>
          <ReportAnalytics analytics={analytics} />
        </>}
      </div>
      {drill && memoOpen && <CommitmentDrawer key={memo.asOf + memo.cents} memo={memo} onClose={() => setDrillTarget(null)}>
        <AccountNavigation accounts={targets} code="committed-memo" onSelect={setDrillTarget} />
      </CommitmentDrawer>}
      {drill && !memoOpen && drillTarget && (drillTarget.salesMilestone
        ? <SalesMilestoneDrawer key={drillTarget.code} target={drillTarget} milestone={drillTarget.salesMilestone} range={drill} onClose={() => setDrillTarget(null)}>
          <AccountNavigation accounts={targets} code={drillTarget.code} onSelect={setDrillTarget} />
        </SalesMilestoneDrawer>
        : <AccountDrawer key={drillTarget.code} target={drillTarget} range={drill} accounts={targets} onSelect={setDrillTarget} onClose={() => setDrillTarget(null)} />)}
    </div>
  );
}
