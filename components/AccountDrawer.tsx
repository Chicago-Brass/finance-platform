"use client";

import { SidebarTable } from "./SidebarTable";
import { memo, useId, useRef, useState } from "react";
import { formatJournalNumber, formatReportAmount } from "@/lib/format";
import { dayBefore, lineTotals, naturalNet, rangeMonths } from "@/lib/reports/account-activity";
import type { AccountActivityLine, AccountActivitySummary, DrillRange } from "@/lib/reports/account-activity";
import { appendSidebarFilters } from "@/lib/reports/sidebar-records";
import { branchLabel } from "@/lib/reports/branch";
import { downloadTableExcel } from "@/lib/reports/export-excel";
import { formatDate } from "@/lib/reports/report-utils";
import { ReportLink } from "./ReportNavigation";
import { useReportQuery } from "./ReportData";
import { SidebarRecordFilters, SidebarRecordsFooter } from "./SidebarRecords";
import { useSidebarFilters, useSidebarRecords } from "./useSidebarRecords";
import { journalLedgerHref, journalLedgerUrl, safeAuditLink } from "./ledger-table-utils";
import { DetailDrawer, DrawerExportButton } from "./DetailDrawer";

export type DrillTarget = { code: string; label: string; context?: string; lineId?: string };
const lineId = (line: AccountActivityLine) => line.id;
const money = (amountCents: number) => formatReportAmount(amountCents / 100);
const percent = (value: number | null) => value == null ? "N/A" : `${value > 0 ? "+" : ""}${(value * 100).toFixed(1)}%`;
function Icon({ path }: { path: string }) {
  return <svg className="drill-icon" viewBox="0 0 24 24" aria-hidden="true"><path d={path} /></svg>;
}

/** Full account context stays independent of the filtered, infinitely loaded record list. */
export function AccountDrawer({ target, range, accounts = [], onSelect, onClose }: {
  target: DrillTarget; range: DrillRange; accounts?: DrillTarget[];
  onSelect: (target: DrillTarget) => void; onClose: () => void;
}) {
  const id = useId();
  const { filters, setFilters, filtered } = useSidebarFilters();
  const { mode, from, to, branch } = range;
  const params = new URLSearchParams({ account: target.code, mode, from, to, ...(branch ? { branch } : {}) });
  const context = useReportQuery<AccountActivitySummary>(`/api/reports/account-activity?${params}&section=summary`);
  const list = useSidebarRecords<AccountActivityLine>({
    url: appendSidebarFilters(`/api/reports/sidebar?kind=account&${params}`, filters), getId: lineId,
  });
  const data = context.data, visible = list.records;
  const counts = list.accountCounts;
  const months = Math.max(1, rangeMonths(from, to).length);
  const net = data ? naturalNet(data.debit, data.credit, data.account.normalBalance) : 0;
  const previous = data?.previous?.net;
  const change = previous == null || previous === 0 ? null : (net - previous) / Math.abs(previous);
  const index = accounts.findIndex(account => account.code === target.code);
  const previousAccount = index > 0 ? accounts[index - 1] : null;
  const nextAccount = index >= 0 && index < accounts.length - 1 ? accounts[index + 1] : null;
  const title = data ? `${data.account.code} ${data.account.name}` : target.label;
  const exportRequest = useRef(false);
  const [exportState, setExportState] = useState<"idle" | "loading" | "error">("idle");
  const exportView = async () => {
    if (exportRequest.current) return;
    exportRequest.current = true;
    setExportState("loading");
    try {
      const exported = await list.exportAll(), totals = lineTotals(exported);
      const context = [target.context ?? "Account activity", `${from} to ${to} | ${branchLabel(branch)} | USD`,
        [filters.query && `Search - ${filters.query}`, filters.month && `Month - ${filters.month}`,
          filters.offset && `Offset - ${filters.offset}`, filters.side !== "all" && `Side - ${filters.side}`].filter(Boolean).join(" | ") || "All activity in selected period"];
      downloadTableExcel(title, context, [
        { label: "Entry #", width: 12 }, { label: "Source record name", width: 46, wrap: true },
        { label: "Debit", width: 16, currency: true }, { label: "Credit", width: 16, currency: true },
        { label: "Client", width: 24, wrap: true }, { label: "Vendor", width: 24, wrap: true }, { label: "Reference #", width: 20 },
        { label: "Date", width: 16, date: true }, { label: "Airtable Link", width: 16, linkLabel: "Open Airtable" },
        { label: "Ledger Link", width: 16, linkLabel: "Open Ledger" },
      ], exported.map(line => [formatJournalNumber(line.entry, line.isReversal), line.sourceRecordName, line.debit / 100, line.credit / 100,
        line.clientNames?.join(", "), line.vendorNames?.join(", "), line.referenceNumber, line.date, safeAuditLink(line.auditLink), journalLedgerUrl(line.entry, line.date)]),
      [["Total", null, totals.debit / 100, totals.credit / 100]]);
      setExportState("idle");
    } catch { setExportState("error"); }
    finally { exportRequest.current = false; }
  };

  return <DetailDrawer titleId={`${id}-title`} className="account-drawer" resize="account" onClose={onClose}>
    <header className="drill-header">
      <div className="drill-heading">{target.context && <p className="drill-eyebrow">{target.context}</p>}<h2 id={`${id}-title`} title={title}>{title}</h2></div>
      <DrawerExportButton disabled={list.pending || list.error || exportState === "loading"} exporting={exportState === "loading"} onClick={exportView} />
      {accounts.length > 1 && <>
        <button type="button" className="drill-icon-button" aria-label={previousAccount ? `Previous account: ${previousAccount.label}` : "No previous account"} disabled={!previousAccount} onClick={() => previousAccount && onSelect(previousAccount)}><Icon path="M18 15l-6-6-6 6" /></button>
        <button type="button" className="drill-icon-button" aria-label={nextAccount ? `Next account: ${nextAccount.label}` : "No next account"} disabled={!nextAccount} onClick={() => nextAccount && onSelect(nextAccount)}><Icon path="M6 9l6 6 6-6" /></button>
      </>}
      <button data-drawer-close type="button" className="drill-icon-button drill-close" aria-label="Close account details" onClick={onClose}><Icon path="M6 6l12 12M18 6L6 18" /></button>
    </header>
    {exportState === "error" && <p className="drill-export-error" role="alert">The export could not be downloaded. Try exporting again.</p>}
    <div ref={list.scrollRef} className="drill-activity-scroll" tabIndex={0} role="region" aria-label="Account activity">
      <section className="drill-analytics" aria-label="Full account period summary" aria-busy={context.pending}>
        {context.error ? <div className="drill-state" role="alert">Account totals could not be loaded. <button className="btn btn-quiet" onClick={context.retry}>Try again</button></div>
          : !data ? <div className="drill-summary-loading" role="status">Loading account totals...</div> : <>
            <p className="sidebar-context-label">Full selected period</p>
            <div className="drill-tiles">{mode === "balance" ? <>
              <div className="drill-tile"><span>Opening · {formatDate(dayBefore(from))}</span><strong>{money(data.opening ?? 0)}</strong></div>
              <div className="drill-tile"><span>Debits</span><strong>{money(data.debit)}</strong>{counts && <small>{counts.debit.toLocaleString("en-US")} lines</small>}</div>
              <div className="drill-tile"><span>Credits</span><strong>{money(data.credit)}</strong>{counts && <small>{counts.credit.toLocaleString("en-US")} lines</small>}</div>
              <div className="drill-tile is-result"><span>Current balance</span><strong>{money((data.opening ?? 0) + net)}</strong><small>As of {formatDate(to)}</small></div>
            </> : <>
              <div className="drill-tile"><span>Net activity</span><strong>{money(net)}</strong><small>{data.account.normalBalance === "credit" ? "Credit" : "Debit"}-normal account</small></div>
              <div className="drill-tile"><span>vs same dates {data.previous?.from.slice(0, 4)}</span><strong>{percent(change)}</strong><small>Prior {money(previous ?? 0)}</small></div>
              <div className="drill-tile"><span>Posted lines</span><strong>{counts?.total.toLocaleString("en-US") ?? (list.pending ? "…" : "N/A")}</strong>
                {counts && <small>{counts.debit.toLocaleString("en-US")} debits / {counts.credit.toLocaleString("en-US")} credits</small>}
              </div>
              <div className="drill-tile"><span>Avg per month</span><strong>{money(Math.round(net / months))}</strong><small>{months} {months === 1 ? "month" : "months"}</small></div>
            </>}</div>
          </>}
      </section>
      <SidebarRecordFilters filters={filters} onChange={setFilters} options={list.options} showOffset />
      {!list.pending && !list.error && <>
            <div className="drill-lines" role="region" aria-label="Account ledger lines">
              <SidebarTable className="drill-table">
                <colgroup>
                  <col className="drill-col-entry" /><col className="drill-col-source" />
                  <col className="drill-col-standard" span={2} />
                  <col className="drill-col-party" span={2} />
                  <col className="drill-col-standard" span={2} />
                  <col className="drill-col-audit" />
                </colgroup>
                <thead><tr>
                  <th scope="col">Entry #</th><th scope="col">Source record name</th><th scope="col" className="num">Debit</th><th scope="col" className="num">Credit</th>
                  <th scope="col">Client</th>
                  <th scope="col">Vendor</th>
                  <th scope="col" title="Reference number" aria-label="Reference number">Ref. #</th>
                  <th scope="col">Date</th><th scope="col" className="drill-audit" aria-label="Audit link">Audit</th>
                </tr></thead>
                <tbody>
                  {visible.length === 0 ? <tr><td colSpan={9} className="drill-empty">{filtered ? "No records match these filters." : "No posted records for this account in these dates."}</td></tr> : visible.map(line => <AccountActivityRow key={line.id} line={line} selected={line.id === target.lineId} />)}
                </tbody>
              </SidebarTable>
            </div>

      </>}
      <SidebarRecordsFooter state={list} />
    </div>
  </DetailDrawer>;
}

const AccountActivityRow = memo(function AccountActivityRow({ line, selected }: { line: AccountActivityLine; selected: boolean }) {
  const audit = safeAuditLink(line.auditLink);
  const clients = line.clientNames?.join(", ");
  const vendors = line.vendorNames?.join(", ");
  return <tr className={selected ? "is-target" : undefined}>
    <td><ReportLink className="drill-entry-link" href={journalLedgerHref(line.entry, line.date)} aria-label={`Open journal entry ${formatJournalNumber(line.entry, line.isReversal)}`}>{formatJournalNumber(line.entry, line.isReversal)}</ReportLink></td>
    <td>{line.sourceRecordName && <span className="drill-copy" title={line.sourceRecordName}>{line.sourceRecordName}</span>}</td>
    <td className="num">{line.debit ? money(line.debit) : <span className="drill-muted">-</span>}</td>
    <td className="num">{line.credit ? money(line.credit) : <span className="drill-muted">-</span>}</td>
    <td>{clients && <span className="drill-copy" title={clients}>{clients}</span>}</td>
    <td>{vendors && <span className="drill-copy" title={vendors}>{vendors}</span>}</td>
    <td>{line.referenceNumber && <span className="drill-copy" title={line.referenceNumber}>{line.referenceNumber}</span>}</td>
    <td><time dateTime={line.date}>{formatDate(line.date)}</time></td>
    <td className="drill-audit">
      {audit && <a className="drill-source" href={audit} target="_blank" rel="noopener noreferrer" aria-label={`Open the source record for entry ${line.entry}`}><Icon path="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></a>}
    </td>
  </tr>;
});
