"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { formatReportAmount } from "@/lib/format";
import { formatDate } from "@/lib/reports/report-utils";
import { AIRTABLE_CONVERTED, DISCREPANCY_PAGE_SIZE } from "@/lib/maintenance/discrepancy";
import type { DiscrepancyPeriod, DiscrepancyReason, DiscrepancyRecordPage, DiscrepancySection, DiscrepancySnapshot } from "@/lib/maintenance/discrepancy";
import { Button } from "./Button";
import { DetailDrawer, DrawerHeader } from "./DetailDrawer";
import { SegmentedControl } from "./FilterControls";
import { MaintenanceTabs } from "./MaintenanceTabs";
import { useReportQuery } from "./ReportData";
import { ReportIcon } from "./ReportIcons";
import { ReportPageHeader } from "./ReportPageHeader";
import { SidebarTable } from "./SidebarTable";
import "./discrepancy-report.css";

const api = "/api/maintenance/discrepancy";
const money = (cents: number | null) => formatReportAmount(cents === null ? null : cents / 100);
const number = (count: number) => count.toLocaleString("en-US");
const periods = [{ value: "ytd", label: "Year to date" }, { value: "all", label: "All time" }] as const;
type Selection = { section: DiscrepancySection; reason: DiscrepancyReason };

export function DiscrepancyReport() {
  const params = useSearchParams();
  const period: DiscrepancyPeriod = params.get("period") === "all" ? "all" : "ytd";
  const snapshot = useReportQuery<DiscrepancySnapshot>(api);
  const [selection, setSelection] = useState<{ period: DiscrepancyPeriod; sectionId: string; reasonId: string } | null>(null);
  const sections = snapshot.data?.periods[period];
  const selectedSection = selection?.period === period ? sections?.find(section => section.id === selection.sectionId) : undefined;
  const selectedReason = selectedSection?.reasons.find(reason => reason.id === selection?.reasonId);

  function changePeriod(next: DiscrepancyPeriod) {
    if (period === next) return;
    setSelection(null);
    window.history.pushState(null, "", next === "all" ? "/progress?tab=discrepancy&period=all" : "/progress?tab=discrepancy");
  }

  return <section className="discrepancy-workspace">
    <ReportPageHeader title="Maintenance" />
    <MaintenanceTabs active="discrepancy" />
    <div className="discrepancy-scroll">
      <div className="discrepancy-intro">
        <div>
          <h2>Discrepancy Report</h2>
          <p>Compare the OLD and NEW charts on Airtable’s Converted income statement.</p>
        </div>
        <a href={AIRTABLE_CONVERTED} target="_blank" rel="noreferrer">Open Airtable report <ReportIcon name="externalLink" /></a>
      </div>
      <div className="discrepancy-controls">
        <SegmentedControl label="Comparison period" options={periods} value={period} onChange={changePeriod} />
        {snapshot.data && <span>{period === "ytd" ? `${snapshot.data.year} chart filters · Snapshot ${formatDate(snapshot.data.asOf)}`
          : `Snapshot through ${formatDate(snapshot.data.asOf)}`}</span>}
      </div>
      {snapshot.pending && <p role="status">Loading Airtable comparison…</p>}
      {snapshot.error && <p role="alert">The Airtable comparison could not be loaded. <Button onClick={snapshot.retry}>Retry</Button></p>}
      {sections && <>
        <div className="discrepancy-overview">
          <table className="discrepancy-table">
            <thead><tr><th scope="col">Section</th><th scope="col">Old</th><th scope="col">New</th><th scope="col">New minus Old</th></tr></thead>
            <tbody>{sections.map(section => <tr key={section.id}>
              <th scope="row"><a href={`#discrepancy-${section.id}`}>{section.title}</a></th>
              <td>{money(section.oldCents)}</td><td>{money(section.newCents)}</td><td>{money(section.differenceCents)}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <div className="discrepancy-sections">
          <h2>What explains the differences?</h2>
          <p>Amounts show each group’s contribution to New minus Old. Select a reason to see its Airtable records.</p>
          {sections.map(section => <Section key={section.id} section={section} onSelect={reason => setSelection({ period, sectionId: section.id, reasonId: reason.id })} />)}
        </div>
      </>}
    </div>
    {selectedSection && selectedReason && snapshot.data && <RecordDrawer key={`${period}/${selectedSection.id}/${selectedReason.id}`}
      selection={{ section: selectedSection, reason: selectedReason }}
      period={period} version={snapshot.data.version} onClose={() => setSelection(null)} />}
  </section>;
}

function Section({ section, onSelect }: { section: DiscrepancySection; onSelect: (reason: DiscrepancyReason) => void }) {
  const { id, title, note, reasons, differenceCents } = section;
  return <section id={`discrepancy-${id}`} className="discrepancy-section" aria-labelledby={`discrepancy-title-${id}`}>
    <header><h3 id={`discrepancy-title-${id}`}>{title}</h3>
      {differenceCents !== null && <strong>{money(differenceCents)}</strong>}</header>
    {note && <p>{note}</p>}
    {reasons.length ? <div className="discrepancy-reasons">
      <table className="discrepancy-table"><thead><tr>
        <th scope="col">Reason</th><th scope="col">Records</th><th scope="col">Amount</th>
      </tr></thead><tbody>
        {reasons.map(reason => <tr key={reason.id} className="discrepancy-reason"
          onClick={reason.count ? event => { if (!(event.target as HTMLElement).closest("button")) onSelect(reason); } : undefined}>
          <th scope="row">{reason.count ? <button type="button" className="discrepancy-row-button" onClick={() => onSelect(reason)}>{reason.label}</button> : reason.label}
            <span>{reason.description}</span></th>
          <td>{reason.count ? number(reason.count) : "-"}</td><td>{money(reason.cents)}</td>
        </tr>)}
      </tbody></table>
    </div> : differenceCents === 0 && <p>The two chart totals agree.</p>}
  </section>;
}

function RecordDrawer({ selection, period, version, onClose }: {
  selection: Selection; period: DiscrepancyPeriod; version: string; onClose: () => void;
}) {
  const [page, setPage] = useState(1);
  const { section, reason } = selection;
  const query = useReportQuery<DiscrepancyRecordPage>(`${api}?${new URLSearchParams({ period, version, section: section.id, reason: reason.id, page: String(page) })}`);
  const pages = Math.ceil(reason.count / DISCREPANCY_PAGE_SIZE);
  return <DetailDrawer titleId="discrepancy-records" descriptionId="discrepancy-records-description" onClose={onClose}>
    <DrawerHeader titleId="discrepancy-records" title={reason.label} eyebrow={<div>{section.title}</div>}
      closeLabel="Close discrepancy records" onClose={onClose} />
    <div className="discrepancy-drawer-body">
      <div className="discrepancy-drawer-summary">
        <p id="discrepancy-records-description">{reason.description}</p>
        <strong>{money(reason.cents)} · {number(reason.count)} {reason.count === 1 ? "record" : "records"}</strong>
      </div>
      {query.pending && <p role="status">Loading records…</p>}
      {query.error && <p role="alert">These records could not be loaded. <Button onClick={query.retry}>Retry</Button></p>}
      {query.data && <div className="discrepancy-drawer-table">
        <SidebarTable><thead><tr>
          <th scope="col">Record</th><th scope="col">Date</th><th scope="col" className="num">Chart amount</th>
          <th scope="col" className="num">Difference</th>
        </tr></thead><tbody>{query.data.records.map(record => <tr key={`${record.side}-${record.table}-${record.id}`}>
          <td><a href={`https://airtable.com/app0Q1UMEdUeWl538/${record.table}/${record.id}`} target="_blank" rel="noreferrer">
            {record.label} <ReportIcon name="externalLink" /></a><small>{record.side} · {record.kind}</small>
            {record.counterpart && <small><a target="_blank" rel="noreferrer"
              href={`https://airtable.com/app0Q1UMEdUeWl538/${record.counterpart.table}/${record.counterpart.id}`}>
              {record.side === "OLD" ? "NEW" : "OLD"} counterpart <ReportIcon name="externalLink" />
            </a></small>}</td>
          <td>{record.date ? formatDate(record.date) : "-"}</td>
          <td className="num">{money(record.sourceCents)}</td>
          <td className="num">{money(record.cents)}</td>
        </tr>)}</tbody></SidebarTable>
      </div>}
      {pages > 1 && <nav className="discrepancy-pagination" aria-label="Record pages">
        <Button disabled={page === 1} onClick={() => setPage(value => value - 1)}>Previous</Button>
        <span aria-live="polite">Page {page} of {pages}</span>
        <Button disabled={page === pages} onClick={() => setPage(value => value + 1)}>Next</Button>
      </nav>}
    </div>
  </DetailDrawer>;
}
