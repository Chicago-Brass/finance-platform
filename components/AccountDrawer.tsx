"use client";

import { ColumnHeader } from "./DataTable";
import { Button } from "./Button";
import { SidebarTable } from "./SidebarTable";
import { memo, useId, useRef, useState } from "react";
import { formatJournalNumber, formatReportAmount } from "@/lib/format";
import { dayBefore, lineTotals, naturalNet, rangeMonths } from "@/lib/reports/account-activity";
import type { AccountActivityLine, AccountActivitySummary, DrillRange } from "@/lib/reports/account-activity";
import { appendSidebarFilters, EMPTY_SIDEBAR_FILTERS } from "@/lib/reports/sidebar-records";
import { branchLabel } from "@/lib/reports/branch";
import { downloadTableExcel } from "@/lib/reports/export-excel";
import { formatDate } from "@/lib/reports/report-utils";
import { ReportLink } from "./ReportNavigation";
import { useReportQuery } from "./ReportData";
import { SidebarRecordFilters, SidebarRecordsFooter } from "./SidebarRecords";
import { useSidebarFilters, useSidebarRecords } from "./useSidebarRecords";
import { journalLedgerHref, journalLedgerUrl, safeAuditLink } from "./ledger-table-utils";
import { DrawerHeader, DetailDrawer, DrawerExportButton } from "./DetailDrawer";

export type DrillTarget = { code: string; label: string; context?: string; lineId?: string;
  salesMilestone?: import("@/lib/reports/sales-milestones").SalesMilestone; total?: number };
const lineId = (line: AccountActivityLine) => line.id;
const money = (amountCents: number) => formatReportAmount(amountCents / 100);
const percent = (value: number | null) => value == null ? "N/A" : `${value > 0 ? "+" : ""}${(value * 100).toFixed(1)}%`;
function Icon({ path }: { path: string }) {
  return <svg className="drill-icon" viewBox="0 0 24 24" aria-hidden="true"><path d={path} /></svg>;
}

function AccountMetric({ label, value, help, result = false }: { label: string; value: string; help: string; result?: boolean }) {
  const tip = useId();
  const [open, setOpen] = useState(false);
  return <div className={`drill-tile${result ? " is-result" : ""}`}>
    <button type="button" className="metric-info" aria-describedby={tip}
      onPointerEnter={event => { if (event.pointerType !== "touch") setOpen(true); }}
      onPointerLeave={() => setOpen(false)} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
      onClick={() => setOpen(true)}
      onKeyDown={event => { if (event.key === "Escape" && open) { event.stopPropagation(); setOpen(false); } }}>
      {label}<svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" stroke="currentColor" fill="none">
        <circle cx="8" cy="8" r="6.5"/><path d="M8 7v5M8 4v1.5" strokeWidth="1.6"/>
      </svg>
    </button>
    <strong>{value}</strong>
    <span id={tip} role="tooltip" hidden={!open}>{help}</span>
  </div>;
}

export function AccountNavigation({ accounts, code, onSelect }: {
  accounts: DrillTarget[]; code: string; onSelect: (target: DrillTarget) => void;
}) {
  if (accounts.length < 2) return null;
  const index = accounts.findIndex(account => account.code === code);
  const previousAccount = index > 0 ? accounts[index - 1] : null;
  const nextAccount = index >= 0 && index < accounts.length - 1 ? accounts[index + 1] : null;
  return <>
    <button type="button" className="drill-icon-button" aria-label={previousAccount ? `Previous account: ${previousAccount.label}` : "No previous account"} disabled={!previousAccount} onClick={() => previousAccount && onSelect(previousAccount)}><Icon path="M18 15l-6-6-6 6" /></button>
    <button type="button" className="drill-icon-button" aria-label={nextAccount ? `Next account: ${nextAccount.label}` : "No next account"} disabled={!nextAccount} onClick={() => nextAccount && onSelect(nextAccount)}><Icon path="M6 9l6 6 6-6" /></button>
  </>;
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
  const dates = `${formatDate(from)} to ${formatDate(to)}`;
  const direction = data?.account.normalBalance === "credit" ? "credits minus debits" : "debits minus credits";
  const title = data ? `${data.account.code} ${data.account.name}` : target.label;
  const showInvoices = target.code === "211.100" || target.code === "121.100";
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
        ...(showInvoices ? [{ label: "Invoice Ref.", width: 32, wrap: true }] : []),
        { label: "Date", width: 16, date: true }, { label: "Airtable Link", width: 16, linkLabel: "Open Airtable" },
        { label: "Ledger Link", width: 16, linkLabel: "Open Ledger" },
        { label: "Entry relationship", width: 26 },
      ], exported.map(line => [formatJournalNumber(line.entry, line.isReversal), line.sourceRecordName, line.debit / 100, line.credit / 100,
        line.clientNames?.join(", "), line.vendorNames?.join(", "), line.referenceNumber, ...(showInvoices ? [line.invoiceReference] : []), line.date, safeAuditLink(line.auditLink), journalLedgerUrl(line.entry, line.date), line.entryRelation ?? null]),
      [["Total", null, totals.debit / 100, totals.credit / 100]]);
      setExportState("idle");
    } catch { setExportState("error"); }
    finally { exportRequest.current = false; }
  };

  return <DetailDrawer titleId={`${id}-title`} className="account-drawer" resize="account" onClose={onClose}>
    <DrawerHeader titleId={`${id}-title`} title={title} closeLabel="Close account details" onClose={onClose}
      eyebrow={target.context && <p className="drill-eyebrow">{target.context}</p>}>
      <DrawerExportButton disabled={list.pending || list.error || exportState === "loading"} exporting={exportState === "loading"} onClick={exportView} />
      <AccountNavigation accounts={accounts} code={target.code} onSelect={onSelect} />
    </DrawerHeader>
    {exportState === "error" && <p className="drill-export-error" role="alert">The export could not be downloaded. Try exporting again.</p>}
    <div ref={list.scrollRef} className="drill-activity-scroll" tabIndex={0} role="region" aria-label="Account activity">
      <section className="drill-analytics" aria-label="Full account period summary" aria-busy={context.pending}>
        {context.error ? <div className="drill-state" role="alert">Account totals could not be loaded. <Button onClick={context.retry}>Try again</Button></div>
          : !data ? <div className="loading-inline" role="status">Loading account totals...</div> : <>
            <div className="drill-tiles">{mode === "balance" ? <>
              <AccountMetric label="Opening balance" value={data.opening == null ? "N/A" : money(data.opening)}
                help={`Account balance at the close of ${formatDate(dayBefore(from))}, before this period's activity.`} />
              <AccountMetric label="Debits" value={money(data.debit)}
                help={`Total debits from ${dates}, including signed corrections.${counts ? ` ${counts.debit.toLocaleString("en-US")} debit lines before filtering.` : ""}`} />
              <AccountMetric label="Credits" value={money(data.credit)}
                help={`Total credits from ${dates}, including signed corrections.${counts ? ` ${counts.credit.toLocaleString("en-US")} credit lines before filtering.` : ""}`} />
              <AccountMetric label="Current balance" result value={data.opening == null ? "N/A" : money(data.opening + net)}
                help={`Balance as of ${formatDate(to)}. Opening balance plus ${direction} for the full period.`} />
            </> : <>
              <AccountMetric label="Net activity" value={money(net)}
                help={`Net activity from ${dates}, calculated as ${direction} before sidebar filters.`} />
              <AccountMetric label="Prior year" value={previous == null ? "N/A" : money(previous)}
                help={data.previous ? `Net activity from ${formatDate(data.previous.from)} to ${formatDate(data.previous.to)}. ${change == null ? "Percentage change is undefined because prior activity was zero." : `Change this period: ${percent(change)} relative to the absolute prior amount.`}` : "No comparable prior-year data is available."} />
              <AccountMetric label="Posted lines" value={counts?.total.toLocaleString("en-US") ?? (list.pending ? "…" : "N/A")}
                help={`All posted lines for this account before sidebar filters.${counts ? ` ${counts.debit.toLocaleString("en-US")} debit lines and ${counts.credit.toLocaleString("en-US")} credit lines.` : ""}`} />
              <AccountMetric label="Avg per month" value={money(Math.round(net / months))}
                help={`Net activity of ${money(net)} divided by ${months} selected ${months === 1 ? "month" : "months"}, including months with no postings.`} />
            </>}</div>
          </>}
      </section>
      {mode === "balance" && target.code === "131.300" && list.options.offsets?.some(item => item.value === "313.900") &&
        <div className="drill-analytics">
          <small>Opening equity entries dated within this period are included in activity. </small>
          <Button onClick={() => setFilters(filters.offset === "313.900" ? EMPTY_SIDEBAR_FILTERS : { ...EMPTY_SIDEBAR_FILTERS, offset: "313.900" })}>
            {filters.offset === "313.900" ? "Show all stock entries" : "Show opening equity entries"}
          </Button>
        </div>}
      <SidebarRecordFilters filters={filters} onChange={setFilters} options={list.options} showOffset />
      {!list.pending && !list.error && <>
            <div className="drill-lines" tabIndex={0} role="region" aria-label="Account ledger lines">
              <SidebarTable className={showInvoices ? "drill-table with-invoices" : "drill-table"}>
                <colgroup>
                  <col className="drill-col-entry" /><col className="drill-col-source" />
                  <col className="drill-col-standard" /><col className="drill-col-standard" />
                  <col className="drill-col-party" /><col className="drill-col-party" />
                  <col className="drill-col-standard" />{showInvoices && <col className="drill-col-invoices" />}<col className="drill-col-standard" />
                  <col className="drill-col-audit" />
                </colgroup>
                <thead><tr>
                  <ColumnHeader scope="col">Entry #</ColumnHeader><ColumnHeader scope="col">Source record name</ColumnHeader><ColumnHeader scope="col" className="num">Debit</ColumnHeader><ColumnHeader scope="col" className="num">Credit</ColumnHeader>
                  <ColumnHeader scope="col">Client</ColumnHeader>
                  <ColumnHeader scope="col">Vendor</ColumnHeader>
                  <ColumnHeader scope="col" title="Reference number" aria-label="Reference number">Ref. #</ColumnHeader>
                  {showInvoices && <ColumnHeader scope="col">Invoice Ref.</ColumnHeader>}
                  <ColumnHeader scope="col">Date</ColumnHeader><ColumnHeader scope="col" className="drill-audit" aria-label="Audit link">Audit</ColumnHeader>
                </tr></thead>
                <tbody>
                  {visible.map(line => <AccountActivityRow key={line.id} line={line} showInvoices={showInvoices} selected={line.id === target.lineId} />)}
                </tbody>
              </SidebarTable>
            </div>

      </>}
      {!list.pending && !list.error && visible.length === 0 ? (
        <div className="drill-empty" role="status">
          <div>
            <Icon path="M5 3h14a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM8 8h8M8 12h8M8 16h4" />
            <strong>{filtered ? "No matching entries" : "No posted entries"}</strong>
            <p>{filtered ? "Try changing or clearing the filters." : "This account has no activity for the selected period."}</p>
          </div>
        </div>
      ) : <SidebarRecordsFooter state={list} />}
    </div>
  </DetailDrawer>;
}

const AccountActivityRow = memo(function AccountActivityRow({ line, selected, showInvoices }: { line: AccountActivityLine; selected: boolean; showInvoices: boolean }) {
  const audit = safeAuditLink(line.auditLink);
  const clients = line.clientNames?.join(", ");
  const vendors = line.vendorNames?.join(", ");
  return <tr className={selected ? "is-target" : undefined}>
    <td><ReportLink className="drill-entry-link" href={journalLedgerHref(line.entry, line.date)} aria-label={`Open journal entry ${formatJournalNumber(line.entry, line.isReversal)}`} title={line.entryRelation ?? undefined}>{formatJournalNumber(line.entry, line.isReversal)}</ReportLink></td>
    <td><span className="drill-copy">{line.sourceRecordName || line.entryRelation}</span></td>
    <td className="num">{line.debit ? money(line.debit) : <span className="drill-muted">-</span>}</td>
    <td className="num">{line.credit ? money(line.credit) : <span className="drill-muted">-</span>}</td>
    <td>{clients && <span className="drill-copy" title={clients}>{clients}</span>}</td>
    <td>{vendors && <span className="drill-copy" title={vendors}>{vendors}</span>}</td>
    <td>{line.referenceNumber && <span className="drill-copy" title={line.referenceNumber}>{line.referenceNumber}</span>}</td>
    {showInvoices && <td><span className="drill-copy" title={line.invoiceReference ?? undefined}>{line.invoiceReference}</span></td>}
    <td><time dateTime={line.date}>{formatDate(line.date)}</time></td>
    <td className="drill-audit">
      {audit && <a className="drill-source" href={audit} target="_blank" rel="noopener noreferrer" aria-label={`Open the source record for entry ${line.entry}`}><Icon path="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></a>}
    </td>
  </tr>;
});
