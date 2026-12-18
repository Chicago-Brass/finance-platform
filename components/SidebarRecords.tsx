"use client";

import { Button } from "./Button";
import { useEffect, useRef, useState } from "react";
import { EMPTY_SIDEBAR_FILTERS } from "@/lib/reports/sidebar-records";
import type { SidebarFilters, SidebarOption, SidebarOptions } from "@/lib/reports/sidebar-records";
import { FilterBar, SearchField } from "./FilterControls";
import { SearchableSelect } from "./SearchableSelect";
import type { SidebarRecordsState } from "./useSidebarRecords";
import "./sidebar-records.css";

function selectedOptions(options: SidebarOption[], value: string) {
  return value && !options.some(option => option.value === value) ? [...options, { value, label: value }] : options;
}

export function SidebarRecordFilters({ filters, onChange, options, showAccount = false, showOffset = false, showSide = true, showOutcome = false, children, clearExtra, searchPlaceholder = "Entry, name or reference" }: {
  filters: SidebarFilters; onChange: (changes: Partial<SidebarFilters>) => void; options: SidebarOptions;
  children?: React.ReactNode; clearExtra?: () => void; searchPlaceholder?: string;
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
    <SearchField label="Search records" value={search} maxLength={200} onChange={setSearch} placeholder={searchPlaceholder} onBlur={commit}
      onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); commit(); } }} />
    <SearchableSelect label="Month" value={filters.month} options={[{ value: "", label: "All months" }, ...selectedOptions(options.months, filters.month)]} onChange={month => onChange({ month })} />
    {showAccount && <SearchableSelect label="Account" value={filters.account} options={[{ value: "", label: "All accounts" }, ...selectedOptions(options.accounts ?? [], filters.account)]} onChange={account => onChange({ account })} />}
    {showOffset && <SearchableSelect label="Offsetting account" value={filters.offset} options={[{ value: "", label: "All offsetting accounts" }, ...selectedOptions(options.offsets ?? [], filters.offset)]} onChange={offset => onChange({ offset })} />}
    {showSide && <SearchableSelect label="Entry side" value={filters.side} options={[{ value: "all", label: "All entries" }, { value: "debit", label: "Debits" }, { value: "credit", label: "Credits" }]} onChange={side => onChange({ side: side as SidebarFilters["side"] })} />}
    {showOutcome && <SearchableSelect label="Outcome" value={filters.outcome} options={[{ value: "all", label: "All outcomes" }, { value: "succeeded", label: "Succeeded" }, { value: "failed", label: "Failed" }, { value: "pending", label: "Pending review" }]} onChange={outcome => onChange({ outcome: outcome as SidebarFilters["outcome"] })} />}
    {children}
    <Button disabled={!clearExtra && !Object.entries(filters).some(([key, value]) => value !== EMPTY_SIDEBAR_FILTERS[key as keyof SidebarFilters])}
      onClick={() => { setSearch(""); clearExtra?.(); onChange({ ...EMPTY_SIDEBAR_FILTERS }); }}>Clear</Button>
  </FilterBar></div>;
}

export function SidebarRecordsFooter<T>({ state }: { state: SidebarRecordsState<T> }) {
  if (state.pending) return <div className="loading-surface" role="status"><span>Loading records...</span></div>;
  if (state.error) return <div className="sidebar-record-status" role="alert"><span>Records could not be loaded.</span><Button onClick={state.retry}>Try again</Button></div>;
  return <>
    {state.exportError && <p className="sidebar-record-status" role="alert">The export could not be downloaded. Try Export Current View again.</p>}
    <div className="sidebar-record-status" role="status">{state.total ? `${state.records.length.toLocaleString("en-US")} shown · ${(state.loadedCount ?? state.records.length).toLocaleString("en-US")} loaded · ${state.total.toLocaleString("en-US")} matching records` : "0 matching records"}</div>
    {(state.hasMore ?? !!state.next) && <div ref={state.sentinelRef} className="sidebar-record-more">
      {state.moreError && <p role="alert">More records could not be loaded. Reload the list to try again.</p>}
      <Button disabled={state.loadingMore} onClick={() => { if (state.moreError) state.retry(); else void state.loadMore(); }}>
        {state.loadingMore ? <span className="loading-inline">Loading more records...</span> : state.moreError ? "Reload records" : "Load more records"}
      </Button>
    </div>}
  </>;
}
