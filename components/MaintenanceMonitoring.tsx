"use client";

import { DataTable, ColumnHeader } from "./DataTable";
import { useState } from "react";
import type { ReactNode } from "react";
import { todayChicago } from "@/lib/dates";
import { monitoringDayOffset, monitoringRequest as request, monitoringScope } from "@/lib/maintenance/query";
import type { MonitoringRange as Range } from "@/lib/maintenance/query";
import { formatDate } from "@/lib/reports/report-utils";
import { formatJournalNumber } from "@/lib/format";
import { Button } from "./Button";
import { LedgerDatePicker } from "./DateFilter";
import { FilterBar, FilterField, SearchField, SegmentedControl } from "./FilterControls";
import { JournalDrawer } from "./JournalEntryDrawer";
import { SearchableSelect } from "./SearchableSelect";
import { MaintenanceTabs } from "./MaintenanceTabs";
import { useReportQuery, useReportRefresh } from "./ReportData";
import { ReportPageHeader } from "./ReportPageHeader";
import { SidebarTable } from "./SidebarTable";
import { useDrawerUrl } from "./useDrawerUrl";
import { safeAuditLink } from "./ledger-table-utils";
import "./maintenance-monitoring.css";

type Drawer = { type: "run" | "rule" | "failure" | "day"; key: string; title: string };
type Row = {
  id: string; started_at?: string; last_at?: string; first_at?: string; trigger?: string; scope?: string; outcome?: string;
  attempts?: number; posted?: number; failures?: number; seconds?: number; requests?: number; lines?: number; posted_records?: number; all_records?: number; all_posted?: number; all_lines?: number;
  name?: string; display_code?: string; family?: string; enabled?: boolean; error?: string;
  source_record_id?: string; source_record_name?: string; rule_code?: string; occurrences?: number;
  resolved_at?: string; note?: string; run_id?: string; entry_number?: number; audit_link?: string;
  finished_at?: string; status?: number;
};
type Day = { day: string; hour?: number; attempts: number; failures: number; requests: number };
type Data = { rows: Row[]; days: Day[]; totals: (Row & { requests?: number }) | null; canResolve: boolean; trackingSince?: string };
type Column = [string, (row: Row) => ReactNode, "num"?];

const PAGE = 50;
const triggerOptions = [{ value: "", label: "All triggers" },
  ...["Nightly cron", "Manual sync", "Targeted push", "Manual record push", "Airtable automation", "Inventory", "API / unknown", "Preview"]
    .map(value => ({ value, label: value }))];
const outcomeOptions = [{ value: "", label: "All outcomes" }, { value: "succeeded", label: "Succeeded" },
  { value: "failed", label: "Failed" }, { value: "pending", label: "Pending review" }];
const views = [{ value: "runs", label: "Sync requests" }, { value: "failures", label: "Failures" }, { value: "rules", label: "Rules" }] as const;
const timestamp = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const stamp = (value?: string) => value ? timestamp.format(new Date(value)) : "-";
const count = (value?: number | null) => value == null ? "-" : value.toLocaleString("en-US");
const chartLabel = (value: string) => value.slice(5).replace("-", "/");

function Status({ value }: { value?: string }) {
  if (!value) return "-";
  const label = value === "pending" ? "Pending review" : value[0].toUpperCase() + value.slice(1);
  return <span className="monitor-status" data-outcome={value.toLowerCase()}>{label}</span>;
}

function Metrics({ items }: { items: [string, ReactNode][] }) {
  return <dl className="monitor-metrics">{items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

function Activity({ days, onDay, hourly = false }: { days: Day[]; onDay?: (day: string) => void; hourly?: boolean }) {
  const [series, setSeries] = useState<"attempts" | "requests">("attempts");
  const max = Math.max(1, ...days.map(day => Math.max(day[series], series === "attempts" ? day.failures : 0)));
  return <section className="monitor-activity" aria-label="Daily activity">
    <div className="monitor-heading"><h2>{hourly ? "Activity by hour" : "Daily activity"} <small>Central Time</small>{series === "attempts" && <small className="monitor-chart-caption">Failed attempts</small>}</h2>
      {onDay && <SegmentedControl label="Chart measure" value={series} onChange={setSeries} options={[{ value: "attempts", label: "Attempts" }, { value: "requests", label: "Requests" }]} />}
    </div>
    <div className={`monitor-plot${hourly ? " is-hourly" : ""}`} role="group" aria-label={series === "attempts" ? "Record attempts and failures by day" : "Sync requests by day"}>{days.map(day => {
      const period = day.hour === undefined ? formatDate(day.day) : `${String(day.hour).padStart(2, "0")}:00`;
      const label = `${period}: ${day[series]} ${series}${series === "attempts" ? `, ${day.failures} failed` : ""}`;
      const bars = <><span className="monitor-bars"><i style={{ height: `${day[series] / max * 100}%` }} />
        {series === "attempts" && <i className="monitor-bar-failed" style={{ height: `${day.failures / max * 100}%`, minHeight: day.failures ? 2 : 0 }} />}</span><small>{day.hour === undefined ? chartLabel(day.day) : day.hour % 6 === 0 ? period : ""}</small></>;
      return onDay ? <button type="button" key={day.day} title={label} aria-label={label} onClick={() => onDay(day.day)}>{bars}</button>
        : <div key={day.hour ?? day.day} role="img" title={label} aria-label={label}>{bars}</div>;
    })}</div>
  </section>;
}

function MonitoringTable({ columns, rows, open, sidebar = false, empty = "No records match these filters." }: {
  columns: Column[]; rows: Row[]; open?: (row: Row) => void; sidebar?: boolean; empty?: string;
}) {
  const cells = <><thead><tr>{columns.map(([title,, style]) => <ColumnHeader key={title} scope="col" className={style}>{title}</ColumnHeader>)}</tr></thead>
    <tbody>{rows.length ? rows.slice(0, PAGE).map(row => <tr key={row.id} className={open ? "monitor-clickable" : undefined}
      onClick={open ? event => { if (!(event.target as HTMLElement).closest("button,a")) open(row); } : undefined}>
      {columns.map(([title, value, style], index) => <td key={title} data-label={title} className={style}>
        {open && index === 0 ? <button type="button" className="monitor-row-link" onClick={() => open(row)}>{value(row)}</button> : value(row)}
      </td>)}</tr>) : <tr><td colSpan={columns.length}>{empty}</td></tr>}</tbody></>;
  return <div className="monitor-scroll" tabIndex={0} role="region" aria-label={sidebar ? "Monitoring detail table" : "Monitoring table"}>
    {sidebar ? <SidebarTable>{cells}</SidebarTable> : <DataTable className="fin-table ledger-data-table">{cells}</DataTable>}
  </div>;
}

function PageControls({ offset, more, change }: { offset: number; more: boolean; change: (offset: number) => void }) {
  if (!offset && !more) return null;
  return <div className="monitor-pagination"><Button disabled={!offset} onClick={() => change(offset - PAGE)}>Previous</Button>
    <span>Page {offset / PAGE + 1}</span><Button disabled={!more} onClick={() => change(offset + PAGE)}>Next</Button></div>;
}

const runColumns: Column[] = [
  ["Started (CT)", row => stamp(row.started_at)], ["Trigger", row => row.trigger], ["Scope", row => row.scope],
  ["Outcome", row => <Status value={row.outcome} />], ["Attempts", row => count(row.attempts), "num"],
  ["Journals", row => count(row.posted), "num"], ["Failures", row => count(row.failures), "num"],
  ["Duration", row => row.seconds == null ? "-" : `${Math.floor(row.seconds / 60)}m ${row.seconds % 60}s`],
];
const failureColumns: Column[] = [
  ["Error", row => row.error], ["Last seen (CT)", row => stamp(row.last_at)], ["Trigger", row => row.trigger],
  ["Affected record", row => row.source_record_id ?? "-"], ["Rule", row => row.rule_code ?? "-"],
  ["Occurrences", row => count(row.occurrences), "num"], ["Resolution", row => <Status value={row.resolved_at ? "Resolved" : "Open"} />],
];
const ruleColumns: Column[] = [
  ["Rule", row => <>{row.display_code ?? row.id} <strong>{row.name}</strong></>], ["Family", row => row.family ?? "-"],
  ["Enabled", row => row.enabled ? "On" : "Off"], ["Requests", row => count(row.requests), "num"], ["Attempts", row => count(row.attempts), "num"],
  ["Posted records", row => count(row.posted_records), "num"], ["Posted journals", row => count(row.posted), "num"], ["Journal lines", row => count(row.lines), "num"],
  ["Failed attempts", row => count(row.failures), "num"], ["Last activity (CT)", row => stamp(row.last_at)],
];

function JournalLink({ row }: { row: Row }) {
  return row.entry_number ? <a href={`/general-ledger?entry=${row.entry_number}`}>{formatJournalNumber(row.entry_number)}</a> : "-";
}

function SourceRecord({ row }: { row: Row }) {
  const label = row.source_record_name ?? row.source_record_id ?? "-", href = safeAuditLink(row.audit_link ?? null);
  return href ? <a href={href} target="_blank" rel="noopener noreferrer">{label}</a> : label;
}

const attemptsColumns: Column[] = [
  ["Time (CT)", row => stamp(row.last_at)], ["Source record", row => <SourceRecord row={row} />], ["Rule", row => row.rule_code],
  ["Outcome", row => <Status value={row.outcome} />], ["Related journal", row => <JournalLink row={row} />],
  ["Error", row => row.error ?? "-"],
];

function DrawerBody({ selected, range, open }: { selected: Drawer; range: Range; open: (drawer: Drawer) => void }) {
  const [tab, setTab] = useState("records"), [offset, setOffset] = useState(0), [outcome, setOutcome] = useState("");
  const [note, setNote] = useState(""), [saving, setSaving] = useState(false), [error, setError] = useState("");
  const refresh = useReportRefresh();
  const currentRange = selected.type === "day" ? { from: selected.key, to: selected.key } : range;
  const base = useReportQuery<Data>(request(selected.type, currentRange, selected.key));
  const view = tab === "calls" ? "calls" : tab === "journals" ? "rule-journals" : selected.type;
  const detailUrl = request(view, currentRange, selected.key, offset, outcome);
  const data = useReportQuery<Data>(detailUrl);
  const totals = base.data?.totals;
  const selectTab = (next: string) => { setTab(next); setOffset(0); setOutcome(""); };
  const resolve = async (resolved: boolean) => {
    setSaving(true); setError("");
    try {
      const response = await fetch("/api/maintenance", { method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: selected.key, resolved, note, seen: totals?.last_at }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setNote(""); refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Resolution could not be saved."); }
    finally { setSaving(false); }
  };
  if (base.pending) return <div className="loading-surface" role="status"><span>Loading details...</span></div>;
  if (base.error) return <p role="alert">Details could not be loaded. <Button onClick={base.retry}>Retry</Button></p>;
  if (selected.type === "failure") {
    if (!totals) return <p>Failure is unavailable.</p>;
    return <>
      <section><h3>Failure details</h3><p>{totals.error}</p><Metrics items={[
        ["Resolution", <Status value={totals.resolved_at ? "Resolved" : "Open"} />], ["First seen", stamp(totals.first_at)],
        ["Last seen", stamp(totals.last_at)], ["Occurrences", count(totals.occurrences)],
      ]} /></section>
      <section><h3>Affected record</h3><p>{totals.source_record_id ? <SourceRecord row={totals} /> : "Request-level error"} {totals.rule_code && ` · ${totals.rule_code}`}</p>
        {totals.run_id && <Button onClick={() => open({ type: "run", key: totals.run_id!, title: totals.trigger ?? "Sync request" })}>View sync request</Button>}
      </section>
      <section><h3>Resolution</h3>{totals.resolved_at && <p>{stamp(totals.resolved_at)} · {totals.note}</p>}
        {base.data?.canResolve && (totals.resolved_at ? <Button disabled={saving} onClick={() => void resolve(false)}>Reopen</Button>
          : <form onSubmit={event => { event.preventDefault(); void resolve(true); }}>
            <label className="monitor-note">Resolution note<textarea required rows={2} maxLength={1000} value={note} onChange={event => setNote(event.target.value)} /></label>
            <Button variant="primary" type="submit" disabled={saving || !note.trim()}>Mark resolved</Button>
          </form>)}
        {error && <p role="alert">{error}</p>}
      </section>
      {!!base.data?.rows.length && <section><h3>Resolution history</h3><MonitoringTable sidebar rows={base.data.rows}
        columns={[["Time (CT)", row => stamp(row.last_at)], ["Action", row => row.outcome], ["Note", row => row.note ?? "-"]]} /></section>}
    </>;
  }
  const rows = data.data?.rows ?? [];
  const columns: Column[] = selected.type === "day" ? runColumns : tab === "calls" ? [
    ["Started (CT)", row => stamp(row.started_at)], ["Finished (CT)", row => stamp(row.finished_at)], ["HTTP status", row => row.status, "num"],
  ] : tab === "journals" ? [
    ["Posted (CT)", row => stamp(row.last_at)], ["Journal", row => <JournalLink row={row} />], ["Source record", row => <SourceRecord row={row} />],
    ["Lines", row => count(row.lines), "num"],
  ] : attemptsColumns;
  return <>
    {selected.type === "run" && totals && <section><h3>Request details</h3><Metrics items={[
      [totals.scope === "Inventory" ? "Recorded (CT)" : "Started (CT)", stamp(totals.started_at)], ["Scope", totals.scope], ["Outcome", <Status value={totals.outcome} />],
      ["Attempts", count(totals.attempts)], ["Journals", count(totals.posted)], ["Failures", count(totals.failures)],
    ]} /></section>}
    {selected.type === "day" && totals && <Metrics items={[["Requests", count(totals.requests)], ["Attempts", count(totals.attempts)], ["Ledger journals posted", count(totals.posted)]]} />}
    {selected.type === "rule" && totals && <Metrics items={[["Requests in range", count(totals.requests)], ["Attempts in range", count(totals.attempts)],
      ["Failures in range", count(totals.failures)], ["All-time records", count(totals.all_records)], ["All-time journals", count(totals.all_posted)], ["All-time lines", count(totals.all_lines)]]} />}
    {(selected.type === "rule" || selected.type === "day") && !!base.data?.days.length && <Activity days={base.data.days} hourly={selected.type === "day"} />}
    <section><div className="monitor-heading"><h3>{selected.type === "day" ? "Sync requests" : selected.type === "rule" ? "Rule records" : "Request records"}</h3>
      {selected.type !== "day" && <SegmentedControl label="Detail view" value={tab} onChange={selectTab}
        options={[{ value: "records", label: "Attempts" }, selected.type === "run" ? { value: "calls", label: "Calls" } : { value: "journals", label: "Journals" }]} />}
    </div>
      {selected.type !== "day" && tab === "records" && <div className="monitor-drawer-filter"><SearchableSelect label="Outcome" value={outcome} options={outcomeOptions}
        onChange={value => { setOutcome(value); setOffset(0); }} /></div>}
      {data.pending ? <div className="loading-surface" role="status"><span>Loading records...</span></div> : data.error ? <p role="alert">Records could not be loaded. <Button onClick={data.retry}>Retry</Button></p> :
        <><MonitoringTable sidebar rows={rows} columns={columns} empty={tab === "calls" ? "No HTTP calls were recorded for this run." : undefined} open={selected.type === "day" ? row => open({ type: "run", key: row.id, title: row.trigger ?? "Sync request" }) : undefined} />
          <PageControls offset={offset} more={rows.length > PAGE} change={setOffset} /></>}
    </section>
  </>;
}

export function MaintenanceMonitoring() {
  const { params, update } = useDrawerUrl(), refresh = useReportRefresh(), today = todayChicago();
  const { view, range } = monitoringScope(params, today);
  const [offset, setOffset] = useState(0), [filter, setFilter] = useState(""), [search, setSearch] = useState("");
  const [dateError, setDateError] = useState("");
  const [failureSearch, setFailureSearch] = useState("");
  const filterSummary = view === "failures" ? [filter === "resolved" ? "Resolved" : "Open", failureSearch].filter(Boolean).join(" · ") : filter;
  const drawerType = params.get("monitor");
  const drawerKey = params.get("item"), drawerTitle = params.get("title");
  const selected = drawerKey && (drawerType === "day" || drawerType === "run" || drawerType === "rule" || drawerType === "failure")
    ? { type: drawerType, key: drawerKey, title: drawerTitle || drawerType } satisfies Drawer : null;
  const open = (drawer: Drawer) => update({ monitor: drawer.type, item: drawer.key, title: drawer.title });
  const close = () => update({ monitor: null, item: null, title: null }, true);
  const data = useReportQuery<Data>(request(view, range, view === "failures" ? failureSearch : "", offset, filter));
  const overview = useReportQuery<Data>(view === "runs" && (offset || filter) ? request(view, range) : null);
  const summary = view === "runs" && (offset || filter) ? overview.data : data.data, totals = summary?.totals, rows = data.data?.rows ?? [];
  const applyDates = ({ from, to }: { from?: string; to: string }) => {
    if (!from || from > to || Date.parse(to)-Date.parse(from)>365*86400000) {
      setDateError("Choose a date range of up to 366 days."); return false;
    }
    setDateError(""); setOffset(0); update({ from, to });
    return true;
  };
  return <article className="report-page ledger-page monitoring-page">
    <ReportPageHeader title="Maintenance" actions={<Button onClick={refresh}>Refresh</Button>} />
    <MaintenanceTabs active="progress" />
    <FilterBar label="Monitoring views" className="monitor-controls"
      mobileSummary={<>{formatDate(range.from)} to {formatDate(range.to)}{filterSummary && <small>{filterSummary}</small>}</>}>
      <SegmentedControl label="Monitoring view" options={views} value={view}
        onChange={next => { setOffset(0); setFilter(""); setSearch(""); setFailureSearch(""); update({ view: next === "runs" ? null : next }); }} />
      <FilterField label="Activity period" className="control-bar-period">
        <LedgerDatePicker key={range.from + range.to} {...range} onRangeChange={applyDates} formLabel="Monitoring activity period"
          rangePresets={[7, 14, 30, 90].map(days => ({ label: `Last ${days} days`, from: monitoringDayOffset(today,1-days), to: today }))} />
      </FilterField>
      {view === "runs" && <SearchableSelect label="Table trigger" value={filter} options={triggerOptions}
        onChange={value => { setFilter(value); setOffset(0); }} />}
      {view === "failures" && <SegmentedControl label="Resolution" value={filter} options={[{ value: "", label: "Open" }, { value: "resolved", label: "Resolved" }]}
        onChange={value => { setFilter(value); setOffset(0); }} />}
      {view !== "runs" && <form className="monitor-range" onSubmit={event => {
        event.preventDefault(); setOffset(0);
        if (view === "rules") setFilter(search.trim()); else setFailureSearch(search.trim());
      }}>
        <SearchField label={view === "rules" ? "Search rules" : "Search failures"} value={search} onChange={value => {
          setSearch(value);
          if (!value) { setOffset(0); if (view === "rules") setFilter(""); else setFailureSearch(""); }
        }} maxLength={80} />
        <Button type="submit">Search</Button>
      </form>}
    </FilterBar>
    {dateError && <p role="alert">{dateError}</p>}
    {view === "runs" && totals && <><Metrics items={[["Sync requests", count(totals.requests)], ["Record attempts", count(totals.attempts)],
      ["Ledger journals posted", count(totals.posted)], ["Open failures", <button type="button" className="monitor-row-link" onClick={() => {
        setOffset(0); setFilter(""); update({ view: "failures", from: monitoringDayOffset(today,-365), to: today });
      }}>{count(totals.failures)}</button>]]} />
      {!!summary?.days.length && <Activity days={summary.days} onDay={day => open({ type: "day", key: day, title: formatDate(day) })} />}</>}
    <section className="statement-panel monitor-list" aria-label={views.find(item => item.value === view)?.label}>
      {data.pending ? <div className="loading-surface" role="status"><span>Loading monitoring data...</span></div> : data.error ? <p role="alert">Monitoring data could not be loaded. <Button onClick={data.retry}>Retry</Button></p>
        : <><MonitoringTable rows={rows} columns={view === "runs" ? runColumns : view === "failures" ? failureColumns : ruleColumns}
          open={row => open({ type: view === "runs" ? "run" : view === "failures" ? "failure" : "rule", key: row.id,
            title: view === "runs" ? row.trigger ?? "Sync request" : view === "failures" ? "Failure details" : `${row.display_code ?? row.id} · ${row.name}` })} />
          <PageControls offset={offset} more={rows.length > PAGE} change={setOffset} /></>}
    </section>
    {selected && <JournalDrawer title={selected.title} closeLabel="Close monitoring detail" onClose={close}>
      <div className="monitor-drawer-content"><DrawerBody key={selected.type + selected.key} selected={selected} range={range} open={open} /></div>
    </JournalDrawer>}
  </article>;
}
