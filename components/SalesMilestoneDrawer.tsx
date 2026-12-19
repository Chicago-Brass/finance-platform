"use client";

import { useId, type ReactNode } from "react";
import { formatReportAmount } from "@/lib/format";
import { salesMilestones, salesMilestoneSourceUrl, type SalesMilestone } from "@/lib/reports/sales-milestones";
import { formatDate } from "@/lib/reports/report-utils";
import { branchLabel } from "@/lib/reports/branch";
import { appendSidebarFilters } from "@/lib/reports/sidebar-records";
import { downloadTableExcel } from "@/lib/reports/export-excel";
import type { DrillRange } from "@/lib/reports/account-activity";
import type { DrillTarget } from "./AccountDrawer";
import { ColumnHeader } from "./DataTable";
import { DetailDrawer, DrawerExportButton, DrawerHeader } from "./DetailDrawer";
import { SidebarRecordFilters, SidebarRecordsFooter } from "./SidebarRecords";
import { SidebarTable } from "./SidebarTable";
import { useSidebarFilters, useSidebarRecords } from "./useSidebarRecords";

type SalesRecord = { record_id: string; event_date: string; branch: string | null; amount: number | string };
const recordId = (row: SalesRecord) => row.record_id;

export function SalesMilestoneDrawer({ target, milestone, range: { from, to, branch }, onClose, children }: {
  target: DrillTarget; milestone: SalesMilestone; range: DrillRange; onClose: () => void; children?: ReactNode;
}) {
  const id = useId();
  const { recordLabel } = salesMilestones[milestone];
  const { filters, setFilters } = useSidebarFilters();
  const params = new URLSearchParams({ milestone, from, to, ...(branch ? { branch } : {}) });
  const list = useSidebarRecords<SalesRecord>({ url: appendSidebarFilters(`/api/reports/sales-milestones?${params}`, filters), getId: recordId });
  const period = `${formatDate(from)} to ${formatDate(to)}`;
  return <DetailDrawer titleId={id} className="account-drawer" resize="account" onClose={onClose}>
    <DrawerHeader titleId={id} title={target.label} eyebrow={<p className="drill-eyebrow">{target.context}</p>}
      closeLabel="Close account details" onClose={onClose}>
      <DrawerExportButton disabled={!list.total || list.exporting} onClick={() => list.exportRecords(records =>
        downloadTableExcel(target.label, [period, branchLabel(branch), filters.query, filters.month], [
          { label: "Date", width: 15, date: true }, { label: recordLabel, width: 26 },
          { label: "Branch", width: 18 }, { label: "Amount", width: 16, currency: true },
          { label: "Airtable", width: 18, linkLabel: "Open Airtable" },
        ], records.map(row => [row.event_date, row.record_id, branchLabel(row.branch ?? "no-branch"), Number(row.amount), salesMilestoneSourceUrl(milestone, row.record_id)]))
      )} />
      {children}
    </DrawerHeader>
    <div ref={list.scrollRef} className="drill-activity-scroll" tabIndex={0} role="region" aria-label="Sales milestone activity">
      <section className="drill-analytics" aria-label="Selected period sales">
        <div className="drill-tiles">
          <div className="drill-tile">Period<strong>{period}</strong></div>
          <div className="drill-tile">Branch<strong>{branchLabel(branch)}</strong></div>
          <div className="drill-tile is-result">Sales total<strong>{formatReportAmount(target.total ?? 0)}</strong></div>
        </div>
      </section>
      <SidebarRecordFilters filters={filters} onChange={setFilters} options={list.options} showSide={false} searchPlaceholder={`${recordLabel} record ID`} />
      <div className="sidebar-record-status"><a className="drill-entry-link" href={`/sales-milestones?${params}`}>View history and manage records</a></div>
      {list.records.length > 0 && <div className="drill-lines">
        <SidebarTable aria-label="Sales milestone records">
          <thead><tr><ColumnHeader scope="col">Date</ColumnHeader><ColumnHeader scope="col">{recordLabel}</ColumnHeader>
            <ColumnHeader scope="col">Branch</ColumnHeader><ColumnHeader scope="col" className="num">Amount</ColumnHeader></tr></thead>
          <tbody>{list.records.map(row => <tr key={row.record_id}>
            <td>{formatDate(row.event_date)}</td>
            <td><a className="drill-entry-link" href={salesMilestoneSourceUrl(milestone, row.record_id)} target="_blank" rel="noopener noreferrer">{row.record_id}</a></td>
            <td>{branchLabel(row.branch ?? "no-branch")}</td><td className="num">{formatReportAmount(Number(row.amount))}</td>
          </tr>)}</tbody>
        </SidebarTable>
      </div>}
      <SidebarRecordsFooter state={list} />
    </div>
  </DetailDrawer>;
}
