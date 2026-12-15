"use client";

import { Button } from "./Button";
import { DismissibleMenu } from "./DismissibleMenu";
import { useState } from "react";
import { ReportForm } from "./ReportNavigation";
import type { BalanceSheetOptions } from "@/lib/reports/balance-sheet";
import { formatDate } from "@/lib/reports/report-utils";
import { balanceDatePresets } from "@/lib/reports/filter-options";
import { CalendarMark } from "./ReportViewControls";
import { FilterField } from "./FilterControls";

export function BalanceSheetFilters({ options }: { options: BalanceSheetOptions }) {
  return <BalanceDatePicker key={options.asOf} options={options} />;
}

function BalanceDatePicker({ options }: { options: BalanceSheetOptions }) {
  const [draft, setDraft] = useState(options.asOf);
  return <FilterField label="As of" className="statement-period-controls">
    <DismissibleMenu className="period-picker">
      <summary className="period-picker-trigger"><CalendarMark /><span>{formatDate(options.asOf)}</span><span aria-hidden="true">▾</span></summary>
      <div className="period-picker-panel">
        <ReportForm aria-label="Custom Balance Sheet date" onSubmit={event => event.currentTarget.closest("details")?.removeAttribute("open")}>
          <FilterField label="As of date" htmlFor="b-asof"><input id="b-asof" name="asof" type="date" min="1900-01-01" value={draft} onChange={event => setDraft(event.target.value)} required /></FilterField>
          <input type="hidden" name="grain" value={options.grain} /><input type="hidden" name="layout" value={options.summary ? "summary" : "detail"} />
          {options.branch && <input type="hidden" name="branch" value={options.branch} />}
          <div className="date-presets date-fill-presets" role="group" aria-label="Quick as-of dates">
            {balanceDatePresets().map(preset => <button key={preset.label} type="button" className="preset-link" aria-pressed={draft === preset.asOf} onClick={() => setDraft(preset.asOf)}>{preset.label}</button>)}
          </div>
          <Button variant="primary" type="submit">Apply date</Button>
        </ReportForm>
      </div>
    </DismissibleMenu>
  </FilterField>;
}
