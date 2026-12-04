"use client";

import { useEffect, useRef, useState } from "react";
import { EMPTY_SIDEBAR_FILTERS } from "@/lib/reports/sidebar-records";
import type { SidebarFilters, SidebarOption, SidebarOptions, SidebarSummary } from "@/lib/reports/sidebar-records";
import { formatReportAmount } from "@/lib/format";
import { FilterBar, SearchField } from "./FilterControls";
import { SearchableSelect } from "./SearchableSelect";
import type { SidebarRecordsState } from "./useSidebarRecords";
import "./sidebar-records.css";

function selectedOptions(options: SidebarOption[], value: string) {
  return value && !options.some(option => option.value === value) ? [...options, { value, label: value }] : options;
}

export function SidebarRecordFilters({ filters, onChange, options, showAccount = false, showOffset = false, showSide = true, showOutcome = false }: {
  filters: SidebarFilters; onChange: (changes: Partial<SidebarFilters>) => void; options: SidebarOptions;
  showAccount?: boolean; showOffset?: boolean; showSide?: boolean; showOutcome?: boolean;
}) {
  const [search, setSearch] = useState(filters.query);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => setSearch(filters.query), [filters.query]);
  useEffect(() => {
    const element = root.current, scroll = element?.closest<HTMLElement>(".sidebar-record-scroll, .drill-activity-scroll, .progress-drawer-body, .journal-content, .period-review-body");
    if (!element || !scroll) return;
    const measure = () => scroll.style.setProperty("--sidebar-filter-height", `${element.getBoundingClientRect().height}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => { observer.disconnect(); scroll.style.removeProperty("--sidebar-filter-height"); };
  }, []);
  const commit = () => { if (search.trim() !== filters.query) onChange({ query: search.trim() }); };
  return <div ref={root} className="sidebar-record-filter-root"><FilterBar className="sidebar-record-filters" role="search" label="Filter sidebar records">
    <SearchField label="Search records" value={search} maxLength={200} onChange={setSearch} placeholder="Entry, name or reference" onBlur={commit}
      onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); commit(); } }} />
    <SearchableSelect label="Month" value={filters.month} options={[{ value: "", label: "All months" }, ...selectedOptions(options.months, filters.month)]} onChange={month => onChange({ month })} />
    {showAccount && <SearchableSelect label="Account" value={filters.account} options={[{ value: "", label: "All accounts" }, ...selectedOptions(options.accounts ?? [], filters.account)]} onChange={account => onChange({ account })} />}
    {showOffset && <SearchableSelect label="Offsetting account" value={filters.offset} options={[{ value: "", label: "All offsetting accounts" }, ...selectedOptions(options.offsets ?? [], filters.offset)]} onChange={offset => onChange({ offset })} />}
    {showSide && <SearchableSelect label="Entry side" value={filters.side} options={[{ value: "all", label: "All entries" }, { value: "debit", label: "Debits" }, { value: "credit", label: "Credits" }]} onChange={side => onChange({ side: side as SidebarFilters["side"] })} />}
    {showOutcome && <SearchableSelect label="Outcome" value={filters.outcome} options={[{ value: "all", label: "All outcomes" }, { value: "succeeded", label: "Succeeded" }, { value: "failed", label: "Failed" }, { value: "pending", label: "Pending review" }]} onChange={outcome => onChange({ outcome: outcome as SidebarFilters["outcome"] })} />}
    <button className="btn btn-quiet" type="button" disabled={!Object.entries(filters).some(([key, value]) => value !== EMPTY_SIDEBAR_FILTERS[key as keyof SidebarFilters])}
      onClick={() => { setSearch(""); onChange({ ...EMPTY_SIDEBAR_FILTERS }); }}>Clear filters</button>
  </FilterBar></div>;
}

export function SidebarRecordSummary({ total, summary }: { total: number; summary: SidebarSummary }) {
  const money = (value: number) => formatReportAmount(value / 100);
  return <section className="sidebar-record-summary" aria-label="Matching record summary">
    <div><span>Matching records</span><strong>{total.toLocaleString("en-US")}</strong></div>
    {summary.debit !== undefined && <div><span>Matching debits</span><strong>{money(summary.debit)}</strong></div>}
    {summary.credit !== undefined && <div><span>Matching credits</span><strong>{money(summary.credit)}</strong></div>}
    {summary.net !== undefined ? <div><span>Net amount</span><strong>{money(summary.net)}</strong></div>
      : summary.debit !== undefined && summary.credit !== undefined && <div><span>Net debit / (credit)</span><strong>{money(summary.debit - summary.credit)}</strong></div>}
    {summary.succeeded !== undefined && <div><span>Succeeded</span><strong>{summary.succeeded.toLocaleString("en-US")}</strong></div>}
    {summary.failed !== undefined && <div><span>Failed</span><strong>{summary.failed.toLocaleString("en-US")}</strong></div>}
    {summary.pending !== undefined && <div><span>Pending review</span><strong>{summary.pending.toLocaleString("en-US")}</strong></div>}
  </section>;
}

export function SidebarRecordsFooter<T>({ state }: { state: SidebarRecordsState<T> }) {
  if (state.pending) return <div className="sidebar-record-status" role="status"><span className="report-spinner" aria-hidden="true" />Loading records...</div>;
  if (state.error) return <div className="sidebar-record-status" role="alert"><span>Records could not be loaded.</span><button className="btn btn-quiet" type="button" onClick={state.retry}>Try again</button></div>;
  return <>
    {state.exportError && <p className="sidebar-record-status" role="alert">The export could not be downloaded. Try Export Current View again.</p>}
    <div className="sidebar-record-status" role="status">{state.total ? `${state.records.length.toLocaleString("en-US")} shown · ${(state.loadedCount ?? state.records.length).toLocaleString("en-US")} loaded · ${state.total.toLocaleString("en-US")} matching records` : "0 matching records"}</div>
    {(state.hasMore ?? !!state.next) && <div ref={state.sentinelRef} className="sidebar-record-more">
      {state.moreError && <p role="alert">More records could not be loaded. Reload the list to try again.</p>}
      <button type="button" className="btn btn-quiet" disabled={state.loadingMore} onClick={() => { if (state.moreError) state.retry(); else void state.loadMore(); }}>
        {state.loadingMore ? "Loading more records..." : state.moreError ? "Reload records" : "Load more records"}
      </button>
    </div>}
  </>;
}
