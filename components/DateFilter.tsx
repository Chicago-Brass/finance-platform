"use client";

import { useState } from "react";
import { DismissibleMenu } from "./DismissibleMenu";
import { todayChicago } from "@/lib/dates";
import { formatDate } from "@/lib/reports/report-utils";
import { balanceDatePresets } from "@/lib/reports/filter-options";
import { CalendarMark } from "./ReportViewControls";
import { ReportForm } from "./ReportNavigation";
import { ledgerDatePresets } from "./ledger-table-utils";
import type { ComponentProps, ReactNode } from "react";
import "./ledger-tables.css";
import { FilterBar, FilterField, InputField } from "./FilterControls";

import { Button } from "./Button";

type Preserved = Record<string, string | undefined>;

/**
 * Native GET fields reset pagination while keeping the date range in the URL.
 * `preserve` carries other active filters through date changes; `children` adds filters to the bar.
 */
export function DateFilter({ from, to, asOfOnly = false, note, preserve = {}, search, children, onRangeChange }: { from?: string; to: string; asOfOnly?: boolean; note?: string; preserve?: Preserved; search?: ReactNode; children?: ReactNode; onRangeChange?: (range: { from?: string; to: string }) => void }) {
  return (
    <FilterBar className="ledger-date-filters no-print" label={asOfOnly ? "Trial Balance date filters" : "General Ledger date filters"}>
      {search}
      <FilterField label={asOfOnly ? "As of" : "Period"} className="control-bar-period">
        <LedgerDatePicker key={`${from ?? ""}:${to}`} from={from} to={to} asOfOnly={asOfOnly} preserve={preserve} onRangeChange={onRangeChange} />
      </FilterField>
      {children}
      {note && <span className="filter-context">{note}</span>}
    </FilterBar>
  );
}

function LedgerDatePicker({ from, to, asOfOnly, preserve = {}, onRangeChange }: Pick<ComponentProps<typeof DateFilter>, "from" | "to" | "asOfOnly" | "preserve" | "onRangeChange">) {
  const today = todayChicago();
  const [draftFrom, setDraftFrom] = useState(from ?? ""), [draftTo, setDraftTo] = useState(to);
  return (
      <DismissibleMenu className="period-picker">
        <summary className="period-picker-trigger"><CalendarMark /><span>{asOfOnly || !from ? formatDate(to) : `${formatDate(from)} - ${formatDate(to)}`}</span><span aria-hidden="true">▾</span></summary>
        <div className={`period-picker-panel${asOfOnly ? "" : " ledger-range-panel"}`}>
          <ReportForm aria-label={asOfOnly ? "Custom Trial Balance date" : "Custom General Ledger dates"} onSubmit={event => {
            event.currentTarget.closest("details")?.removeAttribute("open");
            if (!onRangeChange) return;
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            onRangeChange({ from: asOfOnly ? undefined : String(fields.get("from")), to: String(fields.get("to")) });
          }}>
            <div className={asOfOnly ? "ledger-asof-field" : "ledger-date-fields"}>
              {!asOfOnly && <InputField label="Start date" id="ledger-from" type="date" name="from" value={draftFrom} onChange={event => setDraftFrom(event.target.value)} required />}
              <InputField label={asOfOnly ? "As of date" : "End date"} id="ledger-to" type="date" name="to" value={draftTo} onChange={event => setDraftTo(event.target.value)} required />
            </div>
            <p className="filter-help">{asOfOnly ? "Includes all posted activity through this date." : "Includes both start and end dates."}</p>
            {Object.entries(preserve).map(([key, value]) => value && <input key={key} type="hidden" name={key} value={value} />)}
            <div className="date-presets date-fill-presets" role="group" aria-label={asOfOnly ? "Quick as-of dates" : "Quick ledger periods"}>
              {asOfOnly ? balanceDatePresets(today).map(preset => (
                <button key={preset.label} type="button" className="preset-link" aria-pressed={draftTo === preset.asOf} onClick={() => setDraftTo(preset.asOf)}>{preset.label}</button>
              )) : ledgerDatePresets(today).map(preset => (
                <button key={preset.label} type="button" className="preset-link" aria-pressed={draftFrom === preset.from && draftTo === preset.to} onClick={() => { setDraftFrom(preset.from); setDraftTo(preset.to); }}>{preset.label}</button>
              ))}
            </div>
            <Button variant="primary" type="submit">{asOfOnly ? "Apply date" : "Apply dates"}</Button>
          </ReportForm>
        </div>
      </DismissibleMenu>
  );
}
