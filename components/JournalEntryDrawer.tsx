"use client";

import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { JournalEntry, JournalLine } from "@/lib/reports/journal-entry";
import { formatJournalNumber, formatReportAmount } from "@/lib/format";
import { downloadTableExcel } from "@/lib/reports/export-excel";
import { formatDate } from "@/lib/reports/report-utils";
import { journalLedgerUrl, moneyTotal, safeAuditLink } from "./ledger-table-utils";
import { AccountPill } from "./AccountPill";
import { DetailDrawer, DrawerExportButton } from "./DetailDrawer";
import { useReportQuery, useReportRefresh } from "./ReportData";
import { ReportDataBoundary } from "./ReportNavigation";
import { ReportIcon } from "./ReportIcons";
import { appendSidebarFilters, type SidebarFilters } from "@/lib/reports/sidebar-records";
import { useSidebarFilters, useSidebarRecords, type SidebarRecordsState } from "./useSidebarRecords";
import { SidebarRecordFilters, SidebarRecordSummary, SidebarRecordsFooter } from "./SidebarRecords";
import "./journal-entry-drawer.css";

type Field = [string, string | number | null];
const timestamp = (value: string | null) => value ? new Date(value).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }) : null;

function Fields({ items }: { items: Field[] }) {
  const fields = items.filter(([, value]) => value !== null && value !== "");
  return fields.length ? <dl className="journal-fields">{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl> : null;
}

function SourceLink({ url, label }: { url: string | null; label: string }) {
  const href = safeAuditLink(url);
  return href ? <a className="journal-source-link" href={href} target="_blank" rel="noopener noreferrer" aria-label={label} title={label}><ReportIcon name="externalLink" /></a> : null;
}

function JournalLineTable({ lines, selectedLineId, totals }: { lines: JournalLine[]; selectedLineId?: string; totals?: { debit: number; credit: number } }) {
  return (
        <table className="journal-lines">
          <thead><tr><th scope="col">Account</th><th scope="col" className="journal-money">Debit</th><th scope="col" className="journal-money">Credit</th><th scope="col">Branch</th><th scope="col"><span className="sr-only">Source</span></th></tr></thead>
          <tbody>{lines.map(line => <tr key={line.id} aria-selected={String(line.id) === selectedLineId} className={String(line.id) === selectedLineId ? "journal-selected-line" : undefined}>
            <th scope="row" className="journal-account" title={`${line.account_code} ${line.account?.name ?? ""}`}><AccountPill code={line.account_code} name={line.account?.name ?? null} />{line.notes && <small className="journal-line-note">{line.notes}</small>}</th>
            <td className="journal-money">{Number(line.debit) ? formatReportAmount(Number(line.debit)) : <span className="drill-muted">-</span>}</td><td className="journal-money">{Number(line.credit) ? formatReportAmount(Number(line.credit)) : <span className="drill-muted">-</span>}</td>
            <td>{line.branch || "No branch"}</td>
            <td className="journal-source-cell"><SourceLink url={line.audit_link} label={`Open source for ${line.account_code}`} /></td>
          </tr>)}</tbody>
          {totals && <tfoot><tr><th scope="row">Entry totals</th><td className="journal-money">{formatReportAmount(totals.debit)}</td><td className="journal-money">{formatReportAmount(totals.credit)}</td><td colSpan={2} /></tr></tfoot>}
        </table>
  );
}

const journalLineId = (line: JournalLine) => String(line.id);
function JournalRecordList({ list, filters, setFilters, selectedLineId }: { list: SidebarRecordsState<JournalLine>; filters: SidebarFilters; setFilters: (patch: Partial<SidebarFilters>) => void; selectedLineId?: string }) {
  return <div ref={list.scrollRef} className="sidebar-record-scroll" tabIndex={0} role="region" aria-label="Journal record list">
    <SidebarRecordFilters filters={filters} onChange={setFilters} options={list.options} showAccount />
    {!list.pending && !list.error && <SidebarRecordSummary total={list.total} summary={list.summary} />}
    {!!list.records.length && <JournalLineTable lines={list.records} selectedLineId={selectedLineId} />}
    <SidebarRecordsFooter state={list} />
  </div>;
}

export function JournalSidebarRecords({ entry, selectedLineId }: { entry: JournalEntry; selectedLineId?: string }) {
  const { filters, setFilters } = useSidebarFilters();
  const list = useSidebarRecords<JournalLine>({ url: appendSidebarFilters(`/api/reports/sidebar?kind=journal&entry=${entry.entry_number}`, filters), getId: journalLineId });
  return <>
    <DrawerExportButton disabled={list.pending || list.error || list.exporting} exporting={list.exporting} onClick={() => { void list.exportRecords(lines => exportJournalEntry({ ...entry, lines })); }} />
    <JournalRecordList list={list} filters={filters} setFilters={setFilters} selectedLineId={selectedLineId} />
  </>;
}

/** Compact journal lines; detailed line references stay available in the read data. */
export function JournalEntryDetails({ entry, selectedLineId, recordList }: { entry: JournalEntry; selectedLineId?: string; recordList?: ReactNode }) {
  const debit = moneyTotal(entry.lines.map(line => line.debit)), credit = moneyTotal(entry.lines.map(line => line.credit));
  const balanced = Math.round(debit * 100) === Math.round(credit * 100);
  return <>
    <section className="journal-section" aria-label="Entry details">
      <h3>Entry details</h3>
      <p className="journal-description">{entry.description}</p>
      {entry.reverses_entry_id && <p>{entry.reversed_entry_number ? `Reverses ${formatJournalNumber(entry.reversed_entry_number)}` : "Reversal entry"}</p>}
      <Fields items={[["Source", entry.source_system], ["Table", entry.source_table], ["Record", entry.source_record_id], ["Record name", entry.source_record_name ?? null], ["Accounting date", formatDate(entry.entry_date)], ["Source date", entry.source_date ? formatDate(entry.source_date) : null], ["Transaction type", entry.transaction_type], ["Client", entry.client_names?.join(", ") ?? null], ["Vendor", entry.vendor_names?.join(", ") ?? null], ["Reference number", entry.reference_number ?? null]]} />
      {entry.notes && <div className="journal-notes"><h4>Notes</h4><p>{entry.notes}</p></div>}
    </section>
    <section className="journal-section" aria-label="Journal lines">
      <div className="journal-section-heading"><h3>Journal lines</h3><span>{entry.lines.length} lines</span></div>
      {recordList ? <>{recordList}<dl className="journal-fields" aria-label="Complete journal totals"><div><dt>Entry debits</dt><dd>{formatReportAmount(debit)}</dd></div><div><dt>Entry credits</dt><dd>{formatReportAmount(credit)}</dd></div></dl></> : <div className="journal-lines-scroll" tabIndex={0} role="region" aria-label="All lines in this journal entry">
        <JournalLineTable lines={entry.lines} selectedLineId={selectedLineId} totals={{ debit, credit }} />
      </div>}
      {!balanced && <p className="journal-warning" role="alert">Debit and credit totals differ by {formatReportAmount(Math.abs(debit - credit))}.</p>}
    </section>
    <section className="journal-section" aria-label="Posting information">
      <h3>Posting information</h3>
      <Fields items={[["Rule", entry.rule_code], ["Created", timestamp(entry.created_at)], ["Posted", timestamp(entry.posted_at)], ["Journal ID", entry.id]]} />
    </section>
  </>;
}

export function exportJournalEntry(entry: JournalEntry) {
  downloadTableExcel(
    `Journal entry ${formatJournalNumber(entry.entry_number, !!entry.reverses_entry_id)}`,
    [entry.entry_date, entry.description, entry.rule_code ?? ""].filter(Boolean),
    [
      { label: "Account", width: 42, wrap: true }, { label: "Debit", width: 16, currency: true },
      { label: "Credit", width: 16, currency: true }, { label: "Branch", width: 17 },
      { label: "Notes", width: 36, wrap: true }, { label: "Airtable Link", width: 16, linkLabel: "Open Airtable" },
      { label: "Ledger Link", width: 16, linkLabel: "Open Ledger" },
    ],
    entry.lines.map(line => [`${line.account_code} ${line.account?.name ?? ""}`.trim(), Number(line.debit),
      Number(line.credit), line.branch || "No branch", line.notes, safeAuditLink(line.audit_link),
      journalLedgerUrl(entry.entry_number, entry.entry_date)]),
    [["Entry totals", moneyTotal(entry.lines.map(line => line.debit)), moneyTotal(entry.lines.map(line => line.credit))]],
  );
}

export function JournalEntryDrawer({ entryNumber, selectedLineId, linkedInvoices, onClose }: { entryNumber: number; selectedLineId?: string; linkedInvoices?: string[]; onClose: () => void }) {
  const id = useId();
  const url = `/api/reports/journal-entry?entry=${entryNumber}`;
  const query = useReportQuery<JournalEntry & { canReverse?: boolean }>(url);
  const refresh = useReportRefresh();
  const { filters, setFilters } = useSidebarFilters();
  const list = useSidebarRecords<JournalLine>({ url: appendSidebarFilters(`/api/reports/sidebar?kind=journal&entry=${entryNumber}`, filters), getId: journalLineId });
  const confirm = useRef<HTMLDialogElement>(null);
  const [reversing, setReversing] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; failed: boolean } | null>(null);

  async function reverse() {
    confirm.current?.close();
    setReversing(true);
    setFeedback(null);
    try {
      const response = await fetch(url, { method: "POST" });
      const result = await response.json();
      if (!response.ok) {
        setFeedback({ failed: true, message: result.error ?? "The reversal could not be confirmed." });
        return;
      }
      setFeedback({
        failed: false,
        message: result.status === "pending_review" ? "Reversal submitted for review in Periods." : "Entry reversed.",
      });
      refresh();
    } catch {
      setFeedback({ failed: true, message: "The reversal could not be confirmed. Check the ledger before trying again." });
    } finally {
      setReversing(false);
    }
  }
  return <DetailDrawer titleId={`${id}-title`} className="journal-drawer" onClose={onClose}>
    <header className="drill-header"><div className="drill-heading"><h2 id={`${id}-title`}>Journal entry {formatJournalNumber(entryNumber, !!query.data?.reverses_entry_id)}</h2></div>
      <DrawerExportButton disabled={query.pending || !query.data || list.pending || list.error || list.exporting} exporting={list.exporting} onClick={() => {
        if (!query.data) return;
        const entry = query.data;
        void list.exportRecords(lines => exportJournalEntry({ ...entry, lines }));
      }} />
      <SourceLink url={query.data?.audit_link ?? null} label="Open source record" />
      {query.data?.canReverse && (!feedback || feedback.failed) &&
        <button type="button" className="btn journal-reverse-button" disabled={reversing} onClick={() => confirm.current?.showModal()}>
          {reversing ? "Reversing..." : "Reverse entry"}
        </button>}
      <button data-drawer-close type="button" className="drill-icon-button drill-close" aria-label="Close journal entry" onClick={onClose}><span aria-hidden="true">×</span></button>
    </header>
    {feedback && <p className="journal-reversal-feedback" role={feedback.failed ? "alert" : "status"}>{feedback.message}</p>}
    <dialog ref={confirm} className="ledger-sync-dialog" aria-labelledby={`${id}-reverse-title`}
      onKeyDown={event => event.stopPropagation()}>
      <h2 id={`${id}-reverse-title`}>Reverse journal entry {formatJournalNumber(entryNumber)}?</h2>
      <p>This creates an offsetting entry dated today in Chicago. If the period is closed, the reversal goes to Periods for review.</p>
      <div className="ledger-sync-dialog-actions">
        <button type="button" className="btn btn-quiet" autoFocus onClick={() => confirm.current?.close()}>Cancel</button>
        <button type="button" className="btn journal-reverse-button" onClick={() => void reverse()}>Reverse entry</button>
      </div>
    </dialog>
    <div className="journal-content" aria-busy={query.pending}>
      {!!linkedInvoices?.length && <section className="journal-section" aria-label="Linked invoices">
        <h3>Linked invoices</h3>
        <ul>{linkedInvoices.map((href, index) => <li key={href}><a href={href} target="_blank" rel="noreferrer">Open invoice {index + 1} in Airtable</a></li>)}</ul>
      </section>}
      <ReportDataBoundary resetKey={entryNumber}>
        {query.pending ? <div className="drill-state drill-loading" role="status"><span className="report-spinner" aria-hidden="true" />Loading journal entry...</div> : query.error || !query.data ? <div className="drill-state" role="alert"><p>Journal entry could not be loaded.</p><button type="button" className="btn btn-quiet" onClick={query.retry}>Try again</button></div> : <JournalEntryDetails entry={query.data} selectedLineId={selectedLineId} recordList={<JournalRecordList list={list} filters={filters} setFilters={setFilters} selectedLineId={selectedLineId} />} />}
      </ReportDataBoundary>
    </div>
  </DetailDrawer>;
}
