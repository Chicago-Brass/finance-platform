"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { formatJournalNumber, formatReportAmount } from "@/lib/format";
import { formatDate } from "@/lib/reports/report-utils";
import { groupReconciliationLines, linkedInvoiceUrls, reconciliationGroupStatus, reconciliationTotals, type Session, type Workspace, type Line, type ReconciliationGroup } from "@/lib/reconciliation/model";
import { Button } from "./Button";
import { CheckboxField, FilterBar, SearchField } from "./FilterControls";
import { ReportDialog } from "./ReportDialog";
import { SearchableSelect } from "./SearchableSelect";
import { ReconciliationOverview } from "./ReconciliationOverview";
import { JournalEntryDrawer } from "./JournalEntryDrawer";
import { DetailDrawer, DrawerExportButton } from "./DetailDrawer";
import { ReportPageHeader } from "./ReportPageHeader";
import { useReportRead, useReportRefresh } from "./ReportData";
import { journalLedgerHref, journalLedgerUrl, safeAuditLink } from "./ledger-table-utils";
import "./reconciliation.css";

import { appendSidebarFilters } from "@/lib/reports/sidebar-records";
import { downloadTableExcel } from "@/lib/reports/export-excel";
import { useSidebarFilters, useSidebarRecords } from "./useSidebarRecords";
import { SidebarRecordFilters, SidebarRecordSummary, SidebarRecordsFooter } from "./SidebarRecords";
const paymentLineId = (line: Line) => line.line_id;

const endpoint = "/api/reports/reconciliation";
const money = (cents: number) => formatReportAmount(cents / 100);
const batch = 100;
const clearingOptions = [
  { value: "all", label: "All activity" },
  { value: "outstanding", label: "Outstanding" },
  { value: "cleared", label: "Cleared" },
];

export function ReconciliationWorkspace() {
  const account = useSearchParams().get("account");
  return account ? <DraftWorkspace key={account} accountCode={account} /> : <ReconciliationOverview />;
}

function DraftWorkspace({ accountCode }: { accountCode: string }) {
  const refreshData = useReportRefresh();
  const read = useReportRead();
  const parameters = useSearchParams();
  const lineId = parameters.get("line");
  const [workspace, setWorkspace] = useState<Workspace>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(batch);
  const [verified, setVerified] = useState(false);
  const [discard, setDiscard] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ view: "draft", account: accountCode });
    read<Workspace>(endpoint + "?" + params).then(data => {
      if (controller.signal.aborted) return;
      setWorkspace(data);
      setLoading(false);
    }).catch(reason => {
      if (controller.signal.aborted) return;
      setError(reason instanceof Error ? reason.message : "The reconciliation could not be loaded.");
      setLoading(false);
    });
    return () => controller.abort();
  }, [accountCode, read]);

  const account = workspace?.accounts.find(item => item.code === accountCode);
  const session = workspace?.session;
  const totals = session ? reconciliationTotals(session) : null;
  const canEdit = workspace?.canManage && !!session;
  const allLines = useMemo(() => [...(workspace?.lines ?? [])].sort((a, b) =>
    b.entry_date.localeCompare(a.entry_date) || b.entry_number - a.entry_number || a.line_id.localeCompare(b.line_id, "en", { numeric: true })
  ), [workspace?.lines]);
  const groups = useMemo(() => groupReconciliationLines(allLines), [allLines]);
  const selected = lineId ? groups.find(group => group.lines.some(line => line.line_id === lineId)) : null;
  const cleared = session?.cleared ?? {};
  const status = groups.map(group => ({ group, status: reconciliationGroupStatus(group, cleared) }));
  const fullyCleared = status.filter(row => row.status === "Cleared").length;
  const partlyCleared = status.some(row => row.status === "Partly cleared");
  const term = search.trim().toLowerCase();
  const lines = status.filter(row =>
    (filter === "all" || (filter === "cleared" ? row.status === "Cleared" : row.status !== "Cleared")) &&
    (!term || row.group.lines.some(line => [line.description, line.counterparty, line.vendor ?? "", line.client ?? "",
      line.vendor_type ?? "", line.reference_number, line.rule_code ?? "", formatJournalNumber(line.entry_number, line.reversal)]
      .some(value => value.toLowerCase().includes(term))))
  );

  function openLine(line?: string) {
    const params = new URLSearchParams(parameters);
    if (line) params.set("line", line);
    else params.delete("line");
    const url = `/reconciliation?${params}`;
    if (line) window.history.pushState(null, "", url);
    else window.history.replaceState(null, "", url);
  }

  function overview(completedId?: string) {
    const params = new URLSearchParams(parameters);
    params.delete("account");
    params.delete("line");
    if (completedId) {
      params.set("log", completedId);
      params.set("logAccount", accountCode);
    }
    window.history.pushState(null, "", `/reconciliation${params.size ? `?${params}` : ""}`);
  }

  async function save(action: string, fields: Record<string, string | number | boolean> = {}) {
    setSaving(true);
    setError("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id: session?.id, ...fields }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      refreshData();
      setVerified(false);
      if (action === "clear_group" || action === "unclear_group") {
        setWorkspace(current => current ? { ...current, session: data.session as Session } : current);
      } else {
        dialog.current?.close();
        overview(action === "finish" ? data.session.id : undefined);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Your changes could not be saved.");
    } finally { setSaving(false); }
  }

  return <section className="reconcile">
    <ReportPageHeader title="Reconcile statement" description={account ? `${account.code} ${account.name}` : "Bank and credit card statements"}
      actions={<div className="reconcile-page-actions">
        <Button disabled={saving} onClick={() => overview()}>Back to overview</Button>
        {canEdit && <Button variant="primary" aria-haspopup="dialog" disabled={saving} onClick={() => {
          setError("");
          setVerified(false);
          dialog.current?.showModal();
          setDialogOpen(true);
        }}>Finish reconciliation</Button>}
      </div>} />
    {error && !dialogOpen && <p className="reconcile-error" role="alert">{error}</p>}
    {loading ? <p className="reconcile-empty" role="status">Loading reconciliation…</p> : !account || !session ? (
      <div className="reconcile-empty"><h2>No active reconciliation for this account</h2><p>Return to the overview to start or resume a statement.</p></div>
    ) : <>
      {session && totals && <div className="reconcile-summary" aria-live="polite" aria-label="Statement balances">
        <div><span>Statement dates</span><strong>{formatDate(session.statement_start)} to {formatDate(session.statement_end)}</strong></div>
        <div><span>Beginning balance</span><strong>{money(session.opening_cents)}</strong></div>
        <div><span>Statement ending balance</span><strong>{money(session.ending_cents)}</strong></div>
        <div><span>Cleared balance</span><strong>{money(totals.balance)}</strong></div>
        <div className={totals.difference === 0 ? "balance-matched" : "balance-different"}><span>Difference</span><strong>{money(totals.difference)}</strong></div>
      </div>}

      <div className="reconcile-panel">
        <header className="reconcile-list-head">
          <div><h2>Statement transactions</h2>
            {totals && <p>{fullyCleared} cleared · {groups.length - fullyCleared} outstanding</p>}
          </div>
          <FilterBar className="reconcile-filters" label="Activity filters">
            <SearchField label="Search ledger activity" value={search} onChange={value => { setSearch(value); setLimit(batch); }} placeholder="Entry, description or ref." />
            <SearchableSelect className="reconcile-status-filter" label="Clearing status" options={clearingOptions}
              value={filter} onChange={value => { setFilter(value); setLimit(batch); }} />
          </FilterBar>
        </header>
        <div className="reconcile-table-scroll" role="region" tabIndex={0} aria-label="Reconciliation ledger activity">
          <table>
            <thead><tr>
              <th scope="col" className="reconcile-desktop reconcile-date" title="Payment date when available, otherwise accounting date">Date</th>
              <th scope="col" className="reconcile-desktop reconcile-entry-number">Entry #</th>
              <th scope="col" className="reconcile-desktop reconcile-description">Description</th>
              <th scope="col" className="reconcile-desktop reconcile-vendor-type">Vendor type</th>
              <th scope="col" className="reconcile-desktop reconcile-party">Vendor</th>
              <th scope="col" className="reconcile-desktop reconcile-party">Client</th>
              <th scope="col" className="reconcile-desktop reconcile-reference">Ref. #</th>
              <th scope="col" className="reconcile-desktop reconcile-invoice">Linked invoice</th>
              <th scope="col" className="reconcile-desktop reconcile-amount">{account.normal_balance === "credit" ? "Charges" : "Money in"}</th>
              <th scope="col" className="reconcile-desktop reconcile-amount reconcile-out">{account.normal_balance === "credit" ? "Payments / credits" : "Money out"}</th>
              <th scope="col" className="reconcile-desktop reconcile-status-column">Status</th>
              <th scope="col" className="reconcile-mobile">Transaction</th>
              <th scope="col" className="reconcile-mobile reconcile-mobile-amount reconcile-amount">Amount</th>
              <th scope="col" className="reconcile-action">Action</th>
            </tr></thead>
            <tbody>
              {lines.slice(0, limit).map(({ group, status: rowStatus }) => {
                const line = group.lines[0];
                const cleared = rowStatus === "Cleared";
                const split = group.lines.length > 1;
                const audit = safeAuditLink(line.audit_link);
                const entry = split ? `${group.lines.length} lines` : formatJournalNumber(line.entry_number, line.reversal);
                const invoiceLinks = linkedInvoiceUrls(group.lines.flatMap(item => item.invoice_ids ?? []));
                const displayDate = formatDate(line.payment_date ?? line.entry_date);
                const description = split ? line.counterparty || "Split payment" : line.description;
                const detailLabel = split ? "Open payment breakdown" : `Open journal entry ${entry}`;
                return <tr key={group.key} onClick={() => openLine(line.line_id)}>
                  <td className="reconcile-desktop" title={line.payment_date && line.payment_date !== line.entry_date ? `Accounting date ${formatDate(line.entry_date)}` : undefined}>{displayDate}</td>
                  <td className="reconcile-desktop"><Button variant="link" className="reconcile-entry" onClick={event => { event.stopPropagation(); openLine(line.line_id); }} aria-label={detailLabel}>{entry}</Button></td>
                  <td className="reconcile-desktop" title={description}>{description}</td>
                  <td className="reconcile-desktop" title={line.vendor_type ?? undefined}>{line.vendor_type || "-"}</td>
                  <td className="reconcile-desktop" title={line.vendor}>{line.vendor || "-"}</td>
                  <td className="reconcile-desktop" title={line.client}>{line.client || "-"}</td>
                  <td className="reconcile-desktop" title={line.reference_number}>{line.reference_number || "-"}</td>
                  <td className="reconcile-desktop">{invoiceLinks.length === 1
                    ? <a className="reconcile-entry" href={invoiceLinks[0]} target="_blank" rel="noreferrer" onClick={event => event.stopPropagation()}>Airtable</a>
                    : invoiceLinks.length > 1
                      ? <Button variant="link" className="reconcile-entry" onClick={event => { event.stopPropagation(); openLine(line.line_id); }}>{invoiceLinks.length} invoices</Button>
                      : "-"}</td>
                  <td className="reconcile-desktop reconcile-amount">{group.amount > 0 ? money(group.amount) : "-"}</td>
                  <td className="reconcile-desktop reconcile-amount">{group.amount < 0 ? money(-group.amount) : "-"}</td>
                  <td className="reconcile-desktop"><span className={`reconcile-status ${cleared ? "is-cleared" : ""}`}>{rowStatus}</span></td>
                  <td className="reconcile-mobile" title={description}><strong>{description}</strong><small>{displayDate} · <Button variant="link" className="reconcile-entry" onClick={event => { event.stopPropagation(); openLine(line.line_id); }} aria-label={detailLabel}>{entry}</Button></small></td>
                  <td className="reconcile-mobile reconcile-amount"><strong>{money(group.amount)}</strong><span className={`reconcile-status ${cleared ? "is-cleared" : ""}`}>{rowStatus}</span></td>
                  <td className="reconcile-action">
                    {canEdit ? <Button variant={cleared ? "quiet" : "primary"} disabled={saving} aria-label={`${cleared ? "Undo reconciliation for" : "Reconcile"} entry ${entry}`} onClick={event => {
                      event.stopPropagation(); void save(cleared ? "unclear_group" : "clear_group", { line: line.line_id });
                    }}>{cleared ? "Undo" : "Reconcile"}</Button> : audit && <a href={audit} target="_blank" rel="noreferrer" onClick={event => event.stopPropagation()}>Airtable</a>}
                  </td>
                </tr>;
              })}
            </tbody>
          </table>
          {!lines.length && <p className="reconcile-table-empty" role="status">{allLines.length
            ? "No activity matches these filters."
            : "No posted activity for this statement."}</p>}
        </div>
        {lines.length > limit && <div className="reconcile-more"><span>Showing {limit} of {lines.length} lines</span><Button onClick={() => setLimit(limit + batch)}>Show more</Button></div>}
      </div>

      {canEdit && <footer className="reconcile-finish">
        <div className="reconcile-finish-actions">
          {discard ? <><Button disabled={saving} onClick={() => setDiscard(false)}>Keep reconciliation</Button><Button disabled={saving} onClick={() => void save("discard")}>Confirm cancellation</Button></>
            : <Button disabled={saving} onClick={() => setDiscard(true)}>Cancel reconciliation</Button>}
        </div>
      </footer>}
    </>}
    <ReportDialog ref={dialog} className="reconcile-dialog"
      title="Finish reconciliation?"
      description="Confirm you checked every statement transaction. Uncleared ledger items carry forward."
      onClose={() => { setDialogOpen(false); setError(""); setVerified(false); }}
      onCancel={event => { if (saving) event.preventDefault(); }}>
      {error && dialogOpen && <p className="reconcile-error" role="alert">{error}</p>}
      {session && totals && <form onSubmit={event => {
        event.preventDefault();
        if (verified && totals.difference === 0 && !partlyCleared) void save("finish", { confirmed: true });
      }}>
        <dl className="reconcile-dialog-balances">
          <div><dt>Statement ending balance</dt><dd>{money(session.ending_cents)}</dd></div>
          <div><dt>Cleared balance</dt><dd>{money(totals.balance)}</dd></div>
          <div className={totals.difference === 0 ? "balance-matched" : "balance-different"}><dt>Difference</dt><dd>{money(totals.difference)}</dd></div>
        </dl>
        {partlyCleared ? <p className="filter-help">Review partly cleared payments before finishing.</p>
          : totals.difference !== 0 ? <p className="filter-help">Clear matching transactions until the difference is $0.00.</p>
          : <CheckboxField label="I checked every transaction on the statement." checked={verified}
              onChange={event => setVerified(event.target.checked)} disabled={saving} />}
        <div className="report-dialog-actions">
          <Button onClick={() => dialog.current?.close()} disabled={saving}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={saving || totals.difference !== 0 || partlyCleared || !verified}>
            {saving ? "Finishing…" : "Finish reconciliation"}
          </Button>
        </div>
      </form>}
    </ReportDialog>
    {selected && (selected.lines.length === 1
      ? <JournalEntryDrawer entryNumber={selected.lines[0].entry_number} selectedLineId={selected.lines[0].line_id}
          linkedInvoices={linkedInvoiceUrls(selected.lines[0].invoice_ids)} onClose={() => openLine()} />
      : <PaymentBreakdown group={selected} account={accountCode} onClose={() => openLine()} />)}
  </section>;
}

function PaymentBreakdown({ group, account, onClose }: { group: ReconciliationGroup; account: string; onClose: () => void }) {
  const { filters, setFilters } = useSidebarFilters();
  const list = useSidebarRecords<Line>({ url: appendSidebarFilters(`/api/reports/sidebar?${new URLSearchParams({ kind: "payment", account, line: group.lines[0].line_id })}`,
    { ...filters, side: "all", offset: "", outcome: "all" }), getId: paymentLineId });
  return <DetailDrawer titleId="reconcile-payment-title" className="journal-drawer reconciliation-detail" onClose={onClose}>
    <header className="drill-header"><div className="drill-heading"><h2 id="reconcile-payment-title">Payment breakdown</h2>
      <div>{formatDate(group.lines[0].payment_date ?? group.lines[0].entry_date)} · {money(group.amount)}</div></div>
      <DrawerExportButton disabled={list.pending || list.error || list.exporting} exporting={list.exporting} onClick={() => {
        void list.exportRecords(lines => downloadTableExcel("Payment breakdown", [account],
          [{ label: "Entry #", width: 12 }, { label: "Transaction", width: 50 }, { label: "Date", width: 16, date: true }, { label: "Amount", width: 16, currency: true }, { label: "Airtable Link", width: 16, linkLabel: "Open Airtable" }, { label: "Ledger Link", width: 16, linkLabel: "Open Ledger" }],
          lines.map(line => [formatJournalNumber(line.entry_number, line.reversal), line.description, line.payment_date ?? line.entry_date, line.amount_cents / 100, safeAuditLink(line.audit_link), journalLedgerUrl(line.entry_number, line.entry_date)])));
      }} />
      <button data-drawer-close type="button" className="drill-icon-button drill-close" aria-label="Close payment breakdown" onClick={onClose}>×</button>
    </header>
    <div ref={list.scrollRef} className="drill-activity-scroll" tabIndex={0} role="region" aria-label="Payment ledger lines">
      <SidebarRecordFilters filters={filters} onChange={setFilters} options={list.options} showSide={false} />
      {!list.pending && !list.error && <SidebarRecordSummary total={list.total} summary={list.summary} />}
      {!!list.records.length && <table><thead><tr><th scope="col">Ledger entry</th><th scope="col" className="reconcile-detail-amount">Amount</th></tr></thead>
        <tbody>{list.records.map(line => <tr key={line.line_id}>
          <td><strong>{line.description}</strong><small>
            <a href={journalLedgerHref(line.entry_number, line.entry_date)}>Entry {formatJournalNumber(line.entry_number, line.reversal)}</a>
            {line.rule_code && ` · ${line.rule_code}`}
          </small></td><td className="reconcile-detail-amount">{money(line.amount_cents)}</td>
        </tr>)}</tbody>
      </table>}
      <SidebarRecordsFooter state={list} />
    </div>
  </DetailDrawer>;
}
