"use client";

import { SidebarTable } from "./SidebarTable";
import type { ReactNode } from "react";
import { useId, useRef, useState } from "react";
import type { JournalEntry, JournalLine } from "@/lib/reports/journal-entry";
import { formatJournalNumber, formatReportAmount } from "@/lib/format";
import { formatDate } from "@/lib/reports/report-utils";
import { moneyTotal, safeAuditLink } from "./ledger-table-utils";
import { AccountPill } from "./AccountPill";
import { DetailDrawer } from "./DetailDrawer";
import { useReportQuery, useReportRefresh } from "./ReportData";
import { ReportDataBoundary } from "./ReportNavigation";
import { ReportIcon } from "./ReportIcons";
import "./journal-entry-drawer.css";

type Field = [string, ReactNode];
const timestamp = (value: string | null) => value ? new Date(value).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }) : null;

function Fields({ items }: { items: Field[] }) {
  const fields = items.filter(([, value]) => value != null && value !== "");
  return fields.length ? <dl className="journal-fields">{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl> : null;
}

function SourceLink({ url, label }: { url: string | null; label: string }) {
  const href = safeAuditLink(url);
  return href ? <a className="journal-source-link" href={href} target="_blank" rel="noopener noreferrer" aria-label={label} title={label}><ReportIcon name="externalLink" /></a> : null;
}

type DisplayJournalLine = Pick<JournalLine, "id" | "account_code" | "account" | "debit" | "credit" | "notes" | "audit_link" | "branch">;

export function JournalLines({ lines, selectedLineId, sourceUrl, total = lines.length, totals }: {
  lines: DisplayJournalLine[]; selectedLineId?: string; sourceUrl?: string | null;
  total?: number; totals?: { debit: number; credit: number };
}) {
  const debit = totals?.debit ?? moneyTotal(lines.map(line => line.debit));
  const credit = totals?.credit ?? moneyTotal(lines.map(line => line.credit));
  const hasSource = lines.some(line => line.audit_link !== sourceUrl && !!safeAuditLink(line.audit_link));
  const difference = Math.abs(debit - credit);
  return <section className="journal-section" aria-label="Journal lines">
    <div className="journal-section-heading">
      <h3>Journal lines</h3>
      <span>{total} {total === 1 ? "line" : "lines"}</span>
    </div>
    {lines.length ? <div className="journal-lines-scroll" tabIndex={0} role="region" aria-label="All lines in this journal entry">
      <SidebarTable className="journal-lines">
        <thead><tr>
          <th scope="col">Account</th>
          <th scope="col" className="num">Debit</th>
          <th scope="col" className="num">Credit</th>
          <th scope="col" className="journal-branch">Branch</th>
          {hasSource && <th scope="col" className="journal-source-cell">Audit</th>}
        </tr></thead>
        <tbody>{lines.map(line => {
          const selected = String(line.id) === selectedLineId;
          return <tr key={line.id} aria-selected={selected} className={selected ? "journal-selected-line" : undefined}>
            <th scope="row" className="journal-account" title={`${line.account_code} ${line.account?.name ?? ""}`}>
              <AccountPill code={line.account_code} name={line.account?.name ?? null} />
              {line.notes && <small className="journal-line-note">{line.notes}</small>}
            </th>
            <td className="num">{Number(line.debit) ? formatReportAmount(Number(line.debit)) : <span className="drill-muted">-</span>}</td>
            <td className="num">{Number(line.credit) ? formatReportAmount(Number(line.credit)) : <span className="drill-muted">-</span>}</td>
            <td>{line.branch || "No branch"}</td>
            {hasSource && <td className="journal-source-cell"><SourceLink url={line.audit_link === sourceUrl ? null : line.audit_link} label={`Open source for ${line.account_code}`} /></td>}
          </tr>;
        })}</tbody>
        <tfoot><tr>
          <th scope="row">Entry totals</th>
          <td className="num">{formatReportAmount(debit)}</td>
          <td className="num">{formatReportAmount(credit)}</td>
          <td colSpan={hasSource ? 2 : 1} />
        </tr></tfoot>
      </SidebarTable>
    </div> : <p className="journal-empty">This entry has no journal lines.</p>}
    {Math.round(difference * 100) > 0 && <p className="journal-warning" role="alert">Debit and credit totals differ by {formatReportAmount(difference)}.</p>}
  </section>;
}

export function JournalEntryDetails({ entry, selectedLineId, linkedInvoices = [] }: { entry: JournalEntry; selectedLineId?: string; linkedInvoices?: string[] }) {
  const sourceUrl = safeAuditLink(entry.audit_link);
  const sourceName = entry.source_record_name?.trim();
  const transaction = entry.transaction_type?.trim();
  const description = transaction && sourceName && entry.description === `${transaction} - ${sourceName}`
    ? transaction : entry.description;
  const sourceRecord = sourceUrl ? <a className="journal-record-link" href={sourceUrl} target="_blank" rel="noopener noreferrer" aria-label={sourceName ? `Open source record: ${sourceName}` : "Open source record"}>
    {sourceName || "Open source record"} <ReportIcon name="externalLink" />
  </a> : sourceName;
  const referenceFields: Field[] = [
    ["Source record", sourceRecord],
    ["Client", entry.client_names?.join(", ")],
    ["Vendor", entry.vendor_names?.join(", ")],
    ["Reference number", entry.reference_number],
    ["Transaction type", transaction === description ? null : transaction],
    ["Vendor type", entry.vendor_type],
    ["Source date", entry.source_date && entry.source_date !== entry.entry_date ? formatDate(entry.source_date) : null],
  ];
  const hasSource = referenceFields.some(([, value]) => value) || linkedInvoices.length > 0;
  const sourceHeading = hasSource ? (entry.notes ? "Source and notes" : "Source") : "Notes";
  return <div className="journal-detail">
    <section className="journal-overview" aria-label="Entry overview">
      <p className="journal-meta">
        <time dateTime={entry.entry_date} aria-label={`Accounting date ${formatDate(entry.entry_date)}`}>{formatDate(entry.entry_date)}</time>
        <span className={`journal-status ${entry.status}`}>{entry.status === "pending" ? "Pending review" : "Posted"}</span>
        {entry.rule_code && <span>Rule {entry.rule_code}</span>}
      </p>
      {description && <p className="journal-description">{description}</p>}
      {entry.reverses_entry_id && <p className="journal-reversal-label">{entry.reversed_entry_number ? `Reverses ${formatJournalNumber(entry.reversed_entry_number)}` : "Reversal entry"}</p>}
    </section>
    <JournalLines lines={entry.lines} selectedLineId={selectedLineId} sourceUrl={sourceUrl} />
    {(hasSource || entry.notes) && <section className="journal-section journal-reference" aria-label={sourceHeading}>
      <h3>{sourceHeading}</h3>
      <Fields items={referenceFields} />
      {linkedInvoices.length > 0 && <div className="journal-links">
        {linkedInvoices.map((href, index) => <a key={href} href={href} target="_blank" rel="noreferrer">Open invoice {index + 1} in Airtable <ReportIcon name="externalLink" /></a>)}
      </div>}
      {entry.notes && <div className="journal-notes">{hasSource && <h4>Notes</h4>}<p>{entry.notes}</p></div>}
    </section>}
    <details className="journal-audit">
      <summary>Audit details</summary>
      <Fields items={[
        ["Source system", entry.source_system],
        ["Source table", entry.source_table],
        ["Source record ID", entry.source_record_id === entry.id ? null : entry.source_record_id],
        ["Source event", entry.source_event_type],
        ["Created", timestamp(entry.created_at)],
        ["Created by", entry.created_by],
        ["Posted", timestamp(entry.posted_at)],
        ["Posted by", entry.posted_by],
        ["Reversal reason", entry.reversal_reason],
        ["Journal ID", entry.id],
      ]} />
    </details>
  </div>;
}

export function JournalDrawer({ title, closeLabel = "Close journal entry", closeDisabled, onClose, children }: {
  title: string; closeLabel?: string; closeDisabled?: boolean; onClose: () => void; children: ReactNode;
}) {
  const id = useId();
  return <DetailDrawer titleId={id} className="journal-drawer journal-entry-panel" onClose={onClose}>
    <header className="drill-header">
      <div className="drill-heading"><h2 id={id}>{title}</h2></div>
      <button data-drawer-close type="button" className="drill-icon-button drill-close" aria-label={closeLabel} disabled={closeDisabled} onClick={onClose}>×</button>
    </header>
    <div className="journal-content">{children}</div>
  </DetailDrawer>;
}

export function JournalEntryDrawer({ entryNumber, selectedLineId, linkedInvoices, onClose }: { entryNumber: number; selectedLineId?: string; linkedInvoices?: string[]; onClose: () => void }) {
  const id = useId();
  const url = `/api/reports/journal-entry?entry=${entryNumber}`;
  const query = useReportQuery<JournalEntry & { canReverse?: boolean }>(url);
  const refresh = useReportRefresh();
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
  return <JournalDrawer title={`Journal entry ${formatJournalNumber(entryNumber, !!query.data?.reverses_entry_id)}`} onClose={onClose}>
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
    <div aria-busy={query.pending}>
      <ReportDataBoundary resetKey={entryNumber}>
        {query.pending ? <div className="drill-state drill-loading" role="status"><span className="report-spinner" aria-hidden="true" />Loading journal entry...</div> : query.error || !query.data ? <div className="drill-state" role="alert"><p>Journal entry could not be loaded.</p><button type="button" className="btn btn-quiet" onClick={query.retry}>Try again</button></div> : <>
          <JournalEntryDetails entry={query.data} selectedLineId={selectedLineId} linkedInvoices={linkedInvoices} />
          {query.data.canReverse && (!feedback || feedback.failed) && <div className="journal-actions">
            <button type="button" className="btn btn-quiet journal-reverse-action" disabled={reversing} onClick={() => confirm.current?.showModal()}>
              {reversing ? "Reversing..." : "Reverse entry"}
            </button>
          </div>}
        </>}
      </ReportDataBoundary>
    </div>
  </JournalDrawer>;
}
