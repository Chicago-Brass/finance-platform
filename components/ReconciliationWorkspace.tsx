"use client";

import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { formatJournalNumber, formatReportAmount } from "@/lib/format";
import { formatDate } from "@/lib/reports/report-utils";
import { linkedInvoiceUrls, reconciliationTotals, statementCents, type Session, type Workspace } from "@/lib/reconciliation/model";
import { JournalEntryDrawer } from "./JournalEntryDrawer";
import { ReportPageHeader } from "./ReportPageHeader";
import { safeAuditLink } from "./ledger-table-utils";
import "./reconciliation.css";

const endpoint = "/api/reports/reconciliation";
const money = (cents: number) => formatReportAmount(cents / 100);
const batch = 100;
const dayAfter = (date: string) => new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10);

export function ReconciliationWorkspace() {
  const parameters = useSearchParams();
  const accountCode = parameters.get("account") ?? "";
  const statement = parameters.get("statement") ?? "";
  const lineId = parameters.get("line");
  const viewKey = `${accountCode}/${statement}`;
  const [workspace, setWorkspace] = useState<Workspace>();
  const [loadedView, setLoadedView] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(batch);
  const [verified, setVerified] = useState(false);
  const [discard, setDiscard] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setVerified(false);
    setDiscard(false);
    setWorkspace(current => current ? { ...current, session: null, lines: [], history: [] } : current);
    const params = new URLSearchParams({ account: accountCode });
    if (statement) params.set("statement", statement);
    fetch(endpoint + "?" + params, { signal: controller.signal, cache: "no-store" }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      if (controller.signal.aborted) return;
      setWorkspace(data);
      setLoadedView(viewKey);
      setLoading(false);
    }).catch(reason => {
      if (controller.signal.aborted) return;
      setError(reason instanceof Error ? reason.message : "The reconciliation could not be loaded.");
      setLoadedView(viewKey);
      setLoading(false);
    });
    return () => controller.abort();
  }, [accountCode, statement, viewKey, refresh]);

  const account = workspace?.accounts.find(item => item.code === accountCode);
  const previous = workspace?.history[0];
  const ready = !loading && viewKey === loadedView;
  const session = workspace?.session;
  const totals = session ? reconciliationTotals(session) : null;
  const finished = !!session?.finished_at;
  const canEdit = workspace?.canManage && !!session && !finished;
  const allLines = useMemo(() => [...(workspace?.lines ?? [])].sort((a, b) =>
    b.entry_date.localeCompare(a.entry_date) || b.entry_number - a.entry_number || a.line_id.localeCompare(b.line_id, "en", { numeric: true })
  ), [workspace?.lines]);
  const selected = lineId ? allLines.find(line => line.line_id === lineId) : null;
  const term = search.trim().toLowerCase();
  const lines = allLines.filter(line => {
    const cleared = !!session?.cleared[line.line_id];
    return (filter === "all" || (filter === "cleared" ? cleared : !cleared)) &&
      (!term || [line.description, line.counterparty, line.vendor ?? "", line.client ?? "", line.vendor_type ?? "", line.reference_number,
        formatJournalNumber(line.entry_number, line.reversal)].some(value => value.toLowerCase().includes(term)));
  });

  function location(account: string, sessionId: string, line?: string, replace = false) {
    const params = new URLSearchParams();
    if (account) params.set("account", account);
    if (sessionId) params.set("statement", sessionId);
    if (line) params.set("line", line);
    const url = `${window.location.pathname}${params.size ? `?${params}` : ""}`;
    if (replace) window.history.replaceState(null, "", url);
    else window.history.pushState(null, "", url);
  }

  function changeView(account: string, sessionId = "") {
    location(account, sessionId);
    setFilter("all");
    setSearch("");
    setLimit(batch);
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
      setVerified(false);
      if (action === "clear" || action === "unclear") {
        setWorkspace(current => current ? { ...current, session: data.session as Session } : current);
      } else {
        if (action === "finish") changeView(accountCode, data.session.id);
        setRefresh(value => value + 1);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Your changes could not be saved.");
    } finally { setSaving(false); }
  }

  return <section className="reconcile">
    <ReportPageHeader title="Reconciliation" description="Chicago Brass Inc. / Bank and credit card statements" />
    <div className="reconcile-toolbar">
      <label>Account
        <select aria-label="Account" value={accountCode} disabled={!workspace || saving} onChange={event => changeView(event.target.value)}>
          <option value="">Select a bank or card</option>
          {workspace?.accounts.map(item => <option key={item.code} value={item.code}>{item.code} {item.name}</option>)}
        </select>
      </label>
      {account && ready && <label>Statement
        <select aria-label="Statement" value={statement} disabled={saving} onChange={event => changeView(accountCode, event.target.value)}>
          <option value="">{session && !finished ? "Current draft" : "Current statement"}</option>
          {workspace?.history.map(item => <option key={item.id} value={item.id}>Ended {formatDate(item.statement_end)}</option>)}
        </select>
      </label>}
      {!!session && ready && <span className={`reconcile-status ${finished ? "is-cleared" : ""}`}>{finished ? "Reconciled" : "Draft"}</span>}
      {accountCode && <button className="btn btn-quiet reconcile-refresh" disabled={saving || loading} onClick={() => {
        setLoading(true); setError(""); setVerified(false); setRefresh(value => value + 1);
      }}>Reload statement</button>}
    </div>

    {error && <p className="reconcile-error" role="alert">{error}</p>}
    {!ready ? <p className="reconcile-empty" role="status">Loading reconciliation…</p> : !account ? (
      <div className="reconcile-empty"><h2>Choose an account</h2><p>Have the statement handy. You’ll clear transactions from the ledger as you check them off on the statement.</p>
        {!workspace && <button className="btn btn-quiet" onClick={() => setRefresh(value => value + 1)}>Try again</button>}
      </div>
    ) : <>
      {!session && !statement && <form key={accountCode} className="reconcile-setup" onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        try {
          void save("start", {
            account: accountCode,
            start: String(data.get("start")), end: String(data.get("end")),
            opening: statementCents(String(data.get("opening"))), ending: statementCents(String(data.get("ending"))),
          });
        } catch (reason) { setError((reason as Error).message); }
      }}>
        <fieldset disabled={saving || !workspace?.canManage}>
          <legend>Start a statement</legend>
          <p>Use the dates and balances shown on your {account.normal_balance === "credit" ? "credit card" : "bank"} statement.</p>
          <div className="reconcile-setup-fields">
            <label>Statement start<input name="start" type="date" required defaultValue={previous ? dayAfter(previous.statement_end) : undefined} readOnly={!!previous} /></label>
            <label>Statement end<input name="end" type="date" required min={previous ? dayAfter(previous.statement_end) : undefined} /></label>
            <label>Beginning balance<input name="opening" inputMode="decimal" required placeholder="0.00" defaultValue={previous ? (previous.ending_cents / 100).toFixed(2) : undefined} readOnly={!!previous} /></label>
            <label>Ending balance<input name="ending" inputMode="decimal" required placeholder="0.00" /></label>
          </div>
          <button className="btn btn-primary" type="submit">{saving ? "Starting…" : "Start reconciliation"}</button>
        </fieldset>
        {!workspace?.canManage && <p className="reconcile-hint">Finance access is needed to create a draft. You can view completed statements.</p>}
      </form>}
      {session && totals && <div className="reconcile-summary" aria-live="polite" aria-label="Statement balances">
        <div><span>Statement dates</span><strong>{formatDate(session.statement_start)} to {formatDate(session.statement_end)}</strong></div>
        <div><span>Beginning balance</span><strong>{money(session.opening_cents)}</strong></div>
        <div><span>Statement ending balance</span><strong>{money(session.ending_cents)}</strong></div>
        <div><span>Cleared balance</span><strong>{money(totals.balance)}</strong></div>
        <div className={totals.difference === 0 ? "balance-matched" : "balance-different"}><span>Difference</span><strong>{money(totals.difference)}</strong></div>
      </div>}

      {(session || !statement) && <div className="reconcile-panel">
        <header className="reconcile-list-head">
          <div><h2>{session ? "Ledger activity" : "Recent posted activity"}</h2><p>{session && totals
            ? `${totals.count} cleared · ${allLines.filter(line => !session.cleared[line.line_id]).length} outstanding`
            : `${allLines.length} posted lines from the account’s latest 30 days (up to 150)`}</p></div>
          <div className="reconcile-filters">
            <label><span className="sr-only">Search ledger activity</span><input type="search" value={search} onChange={event => { setSearch(event.target.value); setLimit(batch); }} placeholder="Search entry, description or ref." /></label>
            {session && <label><span className="sr-only">Clearing status</span><select value={filter} onChange={event => { setFilter(event.target.value); setLimit(batch); }}><option value="all">All activity</option><option value="outstanding">Outstanding</option><option value="cleared">Cleared</option></select></label>}
          </div>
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
              {lines.slice(0, limit).map(line => {
                const cleared = !!session?.cleared[line.line_id];
                const rowStatus = session ? (cleared ? "Cleared" : "Outstanding") : "Posted";
                const audit = safeAuditLink(line.audit_link);
                const entry = formatJournalNumber(line.entry_number, line.reversal);
                const invoiceLinks = linkedInvoiceUrls(line.invoice_ids);
                const displayDate = formatDate(line.payment_date ?? line.entry_date);
                return <tr key={line.line_id} onClick={() => location(accountCode, statement, line.line_id)}>
                  <td className="reconcile-desktop" title={line.payment_date && line.payment_date !== line.entry_date ? `Accounting date ${formatDate(line.entry_date)}` : undefined}>{displayDate}</td>
                  <td className="reconcile-desktop"><button className="reconcile-entry" type="button" onClick={event => { event.stopPropagation(); location(accountCode, statement, line.line_id); }} aria-label={`Open journal entry ${entry}`}>{entry}</button></td>
                  <td className="reconcile-desktop" title={line.description}>{line.description}</td>
                  <td className="reconcile-desktop" title={line.vendor_type ?? undefined}>{line.vendor_type || "-"}</td>
                  <td className="reconcile-desktop" title={line.vendor}>{line.vendor || "-"}</td>
                  <td className="reconcile-desktop" title={line.client}>{line.client || "-"}</td>
                  <td className="reconcile-desktop" title={line.reference_number}>{line.reference_number || "-"}</td>
                  <td className="reconcile-desktop">{invoiceLinks.length === 1
                    ? <a className="reconcile-entry" href={invoiceLinks[0]} target="_blank" rel="noreferrer" onClick={event => event.stopPropagation()}>Airtable</a>
                    : invoiceLinks.length > 1
                      ? <button className="reconcile-entry" type="button" onClick={event => { event.stopPropagation(); location(accountCode, statement, line.line_id); }}>{invoiceLinks.length} invoices</button>
                      : "-"}</td>
                  <td className="reconcile-desktop reconcile-amount">{line.amount_cents > 0 ? money(line.amount_cents) : "-"}</td>
                  <td className="reconcile-desktop reconcile-amount">{line.amount_cents < 0 ? money(-line.amount_cents) : "-"}</td>
                  <td className="reconcile-desktop"><span className={`reconcile-status ${!session ? "is-posted" : cleared ? "is-cleared" : ""}`}>{rowStatus}</span></td>
                  <td className="reconcile-mobile" title={line.description}><strong>{line.description}</strong><small>{displayDate} · <button className="reconcile-entry" type="button" onClick={event => { event.stopPropagation(); location(accountCode, statement, line.line_id); }} aria-label={`Open journal entry ${entry}`}>{entry}</button></small></td>
                  <td className="reconcile-mobile reconcile-amount"><strong>{money(line.amount_cents)}</strong><span className={`reconcile-status ${!session ? "is-posted" : cleared ? "is-cleared" : ""}`}>{rowStatus}</span></td>
                  <td className="reconcile-action">
                    {canEdit ? <button type="button" className={`btn ${cleared ? "btn-quiet" : "btn-primary"}`} disabled={saving} aria-label={`${cleared ? "Unclear" : "Clear"} entry ${entry}`} onClick={event => {
                      event.stopPropagation(); void save(cleared ? "unclear" : "clear", { line: line.line_id });
                    }}>{cleared ? "Unclear" : "Clear"}</button> : audit && <a href={audit} target="_blank" rel="noreferrer" onClick={event => event.stopPropagation()}>Airtable</a>}
                  </td>
                </tr>;
              })}
              {!lines.length && <tr><td colSpan={14} className="reconcile-table-empty">{allLines.length ? "No activity matches these filters." : "No posted activity for this statement."}</td></tr>}
            </tbody>
          </table>
        </div>
        {lines.length > limit && <div className="reconcile-more"><span>Showing {limit} of {lines.length} lines</span><button className="btn btn-quiet" onClick={() => setLimit(limit + batch)}>Show more</button></div>}
      </div>}

      {canEdit && totals && <footer className="reconcile-finish">
        <div><label className="reconcile-verify"><input type="checkbox" checked={verified} onChange={event => setVerified(event.target.checked)} /> I checked every transaction on the statement.</label>
          <p>{totals.difference ? "Clear only transactions that appear on the statement. The difference must reach $0.00." : "Outstanding items can carry forward to the next statement."}</p></div>
        <div className="reconcile-finish-actions">
          {discard ? <><button className="btn btn-quiet" disabled={saving} onClick={() => setDiscard(false)}>Keep draft</button><button className="btn btn-quiet" disabled={saving} onClick={() => void save("discard")}>Confirm discard</button></>
            : <button className="btn btn-quiet" disabled={saving} onClick={() => setDiscard(true)}>Discard draft</button>}
          <button className="btn btn-primary" disabled={saving || totals.difference !== 0 || !verified} onClick={() => void save("finish", { confirmed: verified })}>Finish reconciliation</button>
        </div>
      </footer>}
      {finished && session && <p className="reconcile-hint">Finished {formatDate(session.finished_at!.slice(0, 10))}. Outstanding items remain available for a later statement.</p>}
    </>}
    {selected && <JournalEntryDrawer entryNumber={selected.entry_number} selectedLineId={selected.line_id} linkedInvoices={linkedInvoiceUrls(selected.invoice_ids)} onClose={() => location(accountCode, statement, undefined, true)} />}
  </section>;
}
