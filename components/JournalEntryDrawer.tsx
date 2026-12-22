"use client";

import { FIN, FIN_BASE } from "@/supabase/functions/_shared/fin-tables";
import { ColumnHeader } from "./DataTable";
import { Button } from "./Button";
import { SidebarTable } from "./SidebarTable";
import type { ReactNode } from "react";
import { useId, useRef, useState } from "react";
import { linkedInvoiceUrls } from "@/lib/reconciliation/model";
import type { JournalEntry, JournalLine } from "@/lib/reports/journal-entry";
import { formatJournalNumber, formatReportAmount } from "@/lib/format";
import { formatDate } from "@/lib/reports/report-utils";
import { moneyTotal, safeAuditLink } from "./ledger-table-utils";
import { AccountPill } from "./AccountPill";
import { DrawerHeader, DetailDrawer } from "./DetailDrawer";
import { useReportQuery, useReportRefresh } from "./ReportData";
import { ReportDataBoundary } from "./ReportNavigation";
import { ReportIcon } from "./ReportIcons";
import "./journal-entry-drawer.css";

type Field = [string, ReactNode];
const timestamp = (value: string | null) => value ? new Date(value).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }) : null;

export function JournalAudit({ items }: { items: Field[] }) {
  return <details className="journal-section journal-audit">
    <summary>Technical identifiers</summary>
    <JournalFields items={items} />
  </details>;
}

export function JournalFields({ items }: { items: Field[] }) {
  const fields = items.filter(([, value]) => value != null && value !== "");
  return fields.length ? <dl className="journal-fields">{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl> : null;
}

export function JournalSourceAction({ href }: { href: string }) {
  const hostname = new URL(href).hostname;
  const airtable = hostname === "airtable.com" || hostname.endsWith(".airtable.com");
  return <a className="btn btn-quiet journal-source-action" href={href} target="_blank" rel="noopener noreferrer">
    {airtable ? "Open in Airtable" : "Open source record"} <ReportIcon name="externalLink" />
  </a>;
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
          <ColumnHeader scope="col">Account</ColumnHeader>
          <ColumnHeader scope="col" className="num">Debit</ColumnHeader>
          <ColumnHeader scope="col" className="num">Credit</ColumnHeader>
          <ColumnHeader scope="col" className="journal-branch">Branch</ColumnHeader>
          {hasSource && <ColumnHeader scope="col" className="journal-source-cell">Audit</ColumnHeader>}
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
            <td>{line.branch || "Unassigned"}</td>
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
  // Older payment journals can carry an invoice URL as their audit link.
  const sourceUrl = entry.source_system === "airtable" && entry.source_table === FIN.payments
    && entry.source_record_id && /^rec[A-Za-z0-9]{14}$/.test(entry.source_record_id)
    ? `https://airtable.com/${FIN_BASE}/${FIN.payments}/${entry.source_record_id}`
    : safeAuditLink(entry.audit_link);
  const sourceName = entry.source_record_name?.trim();
  const transaction = entry.transaction_type?.trim();
  const description = entry.description?.trim();
  const distinctDescription = description && description !== transaction && description !== sourceName
    && description !== `${transaction} - ${sourceName}` ? description : null;
  const invoiceLinks = [...new Set([...linkedInvoices, ...linkedInvoiceUrls(entry.lines.flatMap(line => line.invoice_ref ?? []))]
    .map(safeAuditLink).filter((href): href is string => !!href && href !== sourceUrl))];
  const sourceFields: Field[] = [
    ["Client", entry.client_names?.filter(name => name.trim()).join(", ") || "-"],
    ["Vendor", entry.vendor_names?.filter(name => name.trim()).join(", ") || "-"],
    ["Vendor type", entry.vendor_type],
    ["Source record", sourceName || "-"],
    ["Source link", sourceUrl ? <JournalSourceAction href={sourceUrl} /> : null],
    ["Related invoices", invoiceLinks.length ? <span className="journal-links">
      {invoiceLinks.map((href, index) => <a key={href} href={href} target="_blank" rel="noopener noreferrer">
        {entry.payment_display?.invoice_labels[href.split("/").pop() ?? ""] || (invoiceLinks.length === 1 ? "View invoice" : `View invoice ${index + 1}`)} <ReportIcon name="externalLink" />
      </a>)}
    </span> : null],
  ];
  const systemPosted = entry.posted_by && ["postgres", "system", "service_role"].includes(entry.posted_by);
  return <div className="journal-detail">
    <section className="journal-section" aria-label="General information">
      <h3>General information</h3>
      <JournalFields items={[
        ["Status", entry.status === "pending" ? <span className="journal-status pending">Pending review</span> : null],
        ["Accounting date", <time dateTime={entry.entry_date}>{formatDate(entry.entry_date)}</time>],
        ["Source date", entry.source_date && entry.source_date !== entry.entry_date ? formatDate(entry.source_date) : null],
        ["Transaction type", transaction || "-"],
        ["Reference", entry.reference_number?.trim() || "-"],
        ["Description", distinctDescription],
        ["Reversal", entry.reverses_entry_id ? (entry.reversed_entry_number ? `Reverses ${formatJournalNumber(entry.reversed_entry_number)}` : "Reversal entry") : null],
        ["Reversal reason", entry.reversal_reason],
        ["Notes", entry.notes],
      ]} />
    </section>
    <section className="journal-section journal-parties" aria-label="Parties and source">
      <h3>Parties and source</h3>
      <JournalFields items={sourceFields} />
    </section>
    <JournalLines lines={entry.lines} selectedLineId={selectedLineId} sourceUrl={sourceUrl} />
    <JournalAudit items={[
      ["Posted", timestamp(entry.posted_at)],
      ["Posted by", systemPosted ? null : entry.posted_by],
      ["Journal ID", entry.id],
      ["Source table", entry.source_table],
      ["Source record ID", entry.source_record_id === entry.id ? null : entry.source_record_id],
      ["Source event", entry.source_event_type],
      ["Source system", entry.source_system?.replace(/^./, letter => letter.toUpperCase())],
      ["Posting rule", entry.rule_code],
      ["Created", timestamp(entry.created_at)],
      ["Created by", entry.created_by],
      ["Posting account", systemPosted ? entry.posted_by : null],
    ]} />
  </div>;
}

export function JournalDrawer({ title, closeLabel = "Close journal entry", closeDisabled, onClose, children }: {
  title: string; closeLabel?: string; closeDisabled?: boolean; onClose: () => void; children: ReactNode;
}) {
  const id = useId();
  return <DetailDrawer titleId={id} className="journal-drawer journal-entry-panel" onClose={onClose}>
    <DrawerHeader titleId={id} title={title} closeLabel={closeLabel} closeDisabled={closeDisabled} onClose={onClose} />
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
        <Button autoFocus onClick={() => confirm.current?.close()}>Cancel</Button>
        <Button className="journal-reverse-button" onClick={() => void reverse()}>Reverse entry</Button>
      </div>
    </dialog>
    <div aria-busy={query.pending}>
      <ReportDataBoundary resetKey={entryNumber}>
        {query.pending ? <div className="loading-surface" role="status"><span>Loading journal entry...</span></div> : query.error || !query.data ? <div className="drill-state" role="alert"><p>Journal entry could not be loaded.</p><Button onClick={query.retry}>Try again</Button></div> : <>
          <JournalEntryDetails entry={query.data} selectedLineId={selectedLineId} linkedInvoices={linkedInvoices} />
          {query.data.canReverse && (!feedback || feedback.failed) && <div className="journal-actions">
            <Button className="journal-reverse-action" disabled={reversing} onClick={() => confirm.current?.showModal()}>
              {reversing ? "Reversing..." : "Reverse entry"}
            </Button>
          </div>}
        </>}
      </ReportDataBoundary>
    </div>
  </JournalDrawer>;
}
