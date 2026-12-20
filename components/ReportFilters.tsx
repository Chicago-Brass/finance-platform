"use client";

import { Button } from "./Button";
import { DismissibleMenu } from "./DismissibleMenu";
import { useState } from "react";
import { ReportForm } from "./ReportNavigation";
import { incomeStatementMonthCount } from "@/lib/reports/income-statement";
import type { IncomeStatementOptions } from "@/lib/reports/income-statement";
import { formatDate, monthEnd, monthStart } from "@/lib/reports/report-utils";
import { incomeDatePresets } from "@/lib/reports/filter-options";
import { CalendarMark } from "./ReportViewControls";
import { SearchableSelect } from "./SearchableSelect";
import { FilterField } from "./FilterControls";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].map((label, index) => ({ label, value: String(index + 1) }));

function CustomPeriod({ options, original }: { options: IncomeStatementOptions; original?: boolean }) {
  const [from, setFrom] = useState(String(options.from)), [to, setTo] = useState(String(options.to));
  const [year, setYear] = useState(String(options.year)), [toYear, setToYear] = useState(String(options.toYear ?? options.year));
  const [error, setError] = useState("");
  return <ReportForm aria-label="Custom reporting period" onChange={() => setError("")} onSubmit={event => {
    const values = new FormData(event.currentTarget);
    try { incomeStatementMonthCount({ year: Number(values.get("year")), from: Number(values.get("from")), to: Number(values.get("to")), toYear: Number(values.get("toYear")) }); }
    catch { event.preventDefault(); setError("Choose an end month on or after the start month, within 99 months."); return; }
    event.currentTarget.closest("details")?.removeAttribute("open");
  }}>
    <div className="period-months"><FilterField label="Start year" htmlFor="f-year"><input id="f-year" name="year" type="number" min="1900" max="9999" value={year} onChange={event => setYear(event.target.value)} required /></FilterField>
      <FilterField label="End year" htmlFor="f-to-year"><input id="f-to-year" name="toYear" type="number" min="1900" max="9999" value={toYear} onChange={event => setToYear(event.target.value)} required /></FilterField></div>
    <div className="period-months"><SearchableSelect label="Start month" name="from" value={from} options={MONTHS} onChange={value => { setFrom(value); setError(""); }} /><SearchableSelect label="End month" name="to" value={to} options={MONTHS} onChange={value => { setTo(value); setError(""); }} /></div>
    <input type="hidden" name="grain" value={options.grain} /><input type="hidden" name="layout" value={options.summary ? "summary" : "detail"} />
    {original && <input type="hidden" name="basis" value="original" />}
    {options.branch && <input type="hidden" name="branch" value={options.branch} />}
    <div className="date-presets date-fill-presets" role="group" aria-label="Quick reporting periods">
      {incomeDatePresets().map(preset => <button key={preset.label} type="button" className="preset-link"
        aria-pressed={Number(year) === preset.year && Number(toYear) === preset.year && Number(from) === preset.from && Number(to) === preset.to}
        onClick={() => {
          setYear(String(preset.year)); setToYear(String(preset.year));
          setFrom(String(preset.from)); setTo(String(preset.to)); setError("");
        }}>{preset.label}</button>)}
    </div>
    {error && <p className="filter-help" role="alert">{error}</p>}
    <Button variant="primary" type="submit">Apply period</Button>
  </ReportForm>;
}

export function ReportFilters({ options, original }: { options: IncomeStatementOptions; original?: boolean }) {
  const period = `${options.year}:${options.from}:${options.toYear ?? options.year}:${options.to}`;
  return <FilterField label="Period" className="statement-period-controls">
    <DismissibleMenu className="period-picker" key={period}>
      <summary className="period-picker-trigger"><CalendarMark /><span>{formatDate(monthStart(options.year, options.from))} - {formatDate(monthEnd(options.toYear ?? options.year, options.to))}</span><span aria-hidden="true">▾</span></summary>
      <div className="period-picker-panel">
        <CustomPeriod options={options} original={original} />
      </div>
    </DismissibleMenu>
    {options.periodError && <p className="filter-help" role="alert">{options.periodError}</p>}
  </FilterField>;
}
