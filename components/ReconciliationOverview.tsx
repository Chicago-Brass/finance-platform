"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { todayChicago } from "@/lib/dates";
import { formatJournalNumber, formatReportAmount } from "@/lib/format";
import { formatDate } from "@/lib/reports/report-utils";
import { historyPageSize, reconciliationTotals, statementCents, type AccountSummary,
  type ReconciliationOverview as OverviewData, type Session, type ReconciliationGroup } from "@/lib/reconciliation/model";
import { Button } from "./Button";
import { DetailDrawer, DrawerExportButton } from "./DetailDrawer";
import { FilterBar, InputField } from "./FilterControls";
import { ReportDialog } from "./ReportDialog";
import { ReportPageHeader } from "./ReportPageHeader";
import { SearchableSelect } from "./SearchableSelect";
import { journalLedgerHref, journalLedgerUrl, safeAuditLink } from "./ledger-table-utils";
import { useReportRead, useReportRefresh, useReportRevision } from "./ReportData";

import { appendSidebarFilters } from "@/lib/reports/sidebar-records";
import { downloadTableExcel } from "@/lib/reports/export-excel";
import { useSidebarFilters, useSidebarRecords } from "./useSidebarRecords";
import { SidebarRecordFilters, SidebarRecordSummary, SidebarRecordsFooter } from "./SidebarRecords";
const statementGroupId = (group: ReconciliationGroup) => group.key;

const endpoint = "/api/reports/reconciliation";
const money = (value: number) => formatReportAmount(value / 100);
const completionDate = (value: string) => new Date(value).toLocaleDateString("en-US", {
  timeZone: "America/Chicago", month: "short", day: "numeric", year: "numeric",
});

export function ReconciliationOverview({ initialData }: { initialData?: OverviewData }) {
  const parameters = useSearchParams();
  const read = useReportRead(), refreshData = useReportRefresh(), revision = useReportRevision();
  const historyAccount = parameters.get("historyAccount") ?? "";
  const historyPage = Number(parameters.get("historyPage")) || 1;
  const log = parameters.get("log");
  const logAccount = parameters.get("logAccount");
  const [data, setData] = useState(initialData);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(!initialData);
  const [refresh, setRefresh] = useState(0);
  const loaded = useRef<{ refresh: number; revision: number; historyAccount: string; historyPage: number; allHistory?: OverviewData["history"] } | null>(
    initialData ? { refresh: 0, revision, historyAccount, historyPage,
      allHistory: !historyAccount && historyPage === 1 && initialData.historyCount <= historyPageSize ? initialData.history : undefined } : null
  );
  const [starting, setStarting] = useState<string | null>(null);
  const startDialog = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);
  const draft = data?.draft;
  const accounts = (data?.accounts ?? []).filter(account => !["112.200", "231.100"].includes(account.code));
  const options = accounts.map(account => ({ value: account.code, label: `${account.code} ${account.name}` }));

  useEffect(() => {
    const full = loaded.current?.refresh !== refresh || loaded.current?.revision !== revision;
    if (!full && loaded.current?.historyAccount === historyAccount && loaded.current.historyPage === historyPage) return;
    const cached = full ? undefined : loaded.current?.allHistory;
    setError("");
    if (cached) {
      const history = historyAccount ? cached.filter(row => row.account_code === historyAccount) : cached;
      loaded.current = { refresh, revision, historyAccount, historyPage, allHistory: cached };
      setData(current => current && { ...current, history: history.slice((historyPage - 1) * historyPageSize, historyPage * historyPageSize), historyCount: history.length });
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    const query = new URLSearchParams({ view: full ? "overview" : "history", historyAccount, page: String(historyPage) });
    read<OverviewData>(`${endpoint}?${query}`).then(result => {
      if (controller.signal.aborted) return;
      loaded.current = { refresh, revision, historyAccount, historyPage, allHistory: !historyAccount && historyPage === 1 && result.historyCount <= historyPageSize ? result.history : undefined };
      setData(current => full ? result : { ...current, ...result });
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Reconciliations could not be loaded.");
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [historyAccount, historyPage, refresh, revision, read]);

  function navigate(updates: Record<string, string>, replace = false) {
    const next = new URLSearchParams(parameters);
    for (const [key, value] of Object.entries(updates)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    const url = `/reconciliation${next.size ? `?${next}` : ""}`;
    if (replace) window.history.replaceState(null, "", url);
    else window.history.pushState(null, "", url);
  }

  function resume(code: string) {
    navigate({ account: code, log: "", logAccount: "" });
  }

  function openStart(code: string) {
    setError("");
    setStarting(code);
    startDialog.current?.showModal();
  }

  function accountAction(code: string) {
    const ongoing = draft?.account_code === code;
    return <Button aria-label={ongoing ? "Resume" : "Start reconciliation"} aria-haspopup={ongoing ? undefined : "dialog"}
      disabled={loading || saving || (!!draft && !ongoing)}
      title={draft && !ongoing ? "Resume or cancel the active reconciliation first." : undefined} onClick={() => ongoing ? resume(code) : openStart(code)}>
      {ongoing ? "Resume" : "Reconcile"}
    </Button>;
  }

  const selectedAccount = data?.accounts.find(row => row.code === starting);
  return <section className="reconcile reconcile-overview">
    <ReportPageHeader title="Reconciliation" description="Chicago Brass Inc. / Bank and credit card statements" />
    {error && <p className="reconcile-error" role="alert">{error} <Button onClick={() => setRefresh(value => value + 1)}>Retry</Button></p>}
    {!data ? (!error && <p className="reconcile-empty" role="status">Loading reconciliations…</p>) : <>
      <section className="reconcile-panel reconcile-accounts" aria-label="Accounts">
        <div className="reconcile-table-scroll" role="region" aria-label="Reconciliation accounts" tabIndex={0}>
          <table>
            <thead><tr>
              <th scope="col">Account</th>
              <th scope="col" className="reconcile-overview-desktop">Last statement</th>
              <th scope="col" className="reconcile-overview-desktop">Last ending balance</th>
              <th scope="col"><span className="reconcile-overview-desktop">Ledger balance</span><span className="reconcile-overview-mobile">Ledger</span></th>
              <th scope="col" className="reconcile-overview-desktop">Unreconciled items</th>
              <th scope="col"><span className="reconcile-overview-desktop">Unreconciled amount</span><span className="reconcile-overview-mobile">Unreconciled</span></th>
              {data.canManage && <th scope="col" className="reconcile-action">Action</th>}
            </tr></thead>
            <tbody>{accounts.map(account => {
              const lastStatement = account.last_statement_end ? formatDate(account.last_statement_end) : null;
              const lastEnding = account.last_ending_cents === null ? null : money(account.last_ending_cents);
              return <tr key={account.code}>
                <td className="reconcile-account-name"><strong>{account.name}</strong><small>{account.code}</small>
                  {lastStatement && <small className="reconcile-overview-mobile">Last statement {lastStatement}</small>}
                </td>
                <td className="reconcile-overview-desktop">{lastStatement ?? "-"}</td>
                <td className="reconcile-overview-desktop">{lastEnding ?? "-"}</td>
                <td>{money(account.ledger_cents)}
                  {lastEnding && <small className="reconcile-overview-mobile">Last ending {lastEnding}</small>}
                </td>
                <td className="reconcile-overview-desktop">{account.unreconciled_count.toLocaleString("en-US")}</td>
                <td>{money(account.unreconciled_cents)}
                  <small className="reconcile-overview-mobile">{account.unreconciled_count.toLocaleString("en-US")} {account.unreconciled_count === 1 ? "item" : "items"}</small>
                </td>
                {data.canManage && <td className="reconcile-action">{accountAction(account.code)}</td>}
              </tr>;
            })}</tbody>
          </table>
          {!accounts.length && <p className="reconcile-table-empty">No bank or credit card accounts.</p>}
        </div>
      </section>

      <section className="reconcile-panel reconcile-history" aria-labelledby="reconcile-history-title" aria-busy={loading}>
        <header className="reconcile-list-head"><h2 id="reconcile-history-title">Reconciliation history</h2>
          <FilterBar className="reconcile-filters reconcile-history-filter" label="History filters">
            <SearchableSelect className="reconcile-account" label="Account" value={historyAccount}
              options={[{ value: "", label: "All accounts" }, ...options]}
              onChange={value => navigate({ historyAccount: value, historyPage: "", log: "", logAccount: "" })} />
          </FilterBar>
        </header>
        <div className="reconcile-table-scroll" role="region" aria-label="Completed reconciliation statements" tabIndex={0}>
          <table>
            <thead><tr><th scope="col">Account</th><th scope="col">Statement dates</th><th scope="col" className="reconcile-overview-desktop">Completed</th>
              <th scope="col" className="reconcile-amount reconcile-history-opening">Beginning balance</th>
              <th scope="col" className="reconcile-amount">Ending balance</th><th scope="col" className="reconcile-amount reconcile-history-difference">Difference</th></tr></thead>
            <tbody>{!loading && data.history.map(row => {
              const account = data.accounts.find(item => item.code === row.account_code);
              const open = () => navigate({ log: row.id, logAccount: row.account_code });
              return <tr key={row.id} onClick={open}>
                <td className="reconcile-account-name"><Button variant="link" className="reconcile-entry"
                  onClick={event => { event.stopPropagation(); open(); }}
                  aria-label={`View ${account?.name ?? row.account_code} statement ending ${formatDate(row.statement_end)}`}>{account?.name ?? row.account_code}</Button>
                  {row.reconciliation_basis === "payment_date" && <small>Payment dates</small>}</td>
                <td>{formatDate(row.statement_start)} to {formatDate(row.statement_end)}
                  {row.finished_at && <small className="reconcile-overview-mobile">Completed {completionDate(row.finished_at)}</small>}
                </td>
                <td className="reconcile-overview-desktop">{row.finished_at ? completionDate(row.finished_at) : "—"}</td>
                <td className="reconcile-amount reconcile-history-opening">{money(row.opening_cents)}</td>
                <td className="reconcile-amount">{money(row.ending_cents)}</td>
                <td className="reconcile-amount reconcile-history-difference">{row.reconciliation_basis === "payment_date" ? "-" : money(0)}</td>
              </tr>;
            })}</tbody>
          </table>
          {(loading || !data.history.length) && <p role="status" className="reconcile-table-empty">{loading ? "Loading statements…" : "No completed reconciliations."}</p>}
        </div>
        {(data.historyCount > historyPageSize || historyPage > 1) && <div className="reconcile-more">
          <span>Page {historyPage} of {Math.max(1, Math.ceil(data.historyCount / historyPageSize))}</span>
          <div className="reconcile-page-actions">
            <Button disabled={loading || historyPage <= 1} onClick={() => navigate({ historyPage: historyPage > 2 ? String(historyPage - 1) : "" })}>Previous</Button>
            <Button disabled={loading || historyPage * historyPageSize >= data.historyCount} onClick={() => navigate({ historyPage: String(historyPage + 1) })}>Next</Button>
          </div>
        </div>}
      </section>
    </>}

    <ReportDialog ref={startDialog} className="reconcile-dialog" title="Start reconciliation"
      description={selectedAccount?.last_statement_end ? "The start date and beginning balance carry forward from the last completed statement."
        : "Enter the bank statement details for this account."}
      onClose={() => setStarting(null)} onCancel={event => { if (saving) event.preventDefault(); }}>
      {selectedAccount && <StartStatement account={selectedAccount} saving={saving}
        onCancel={() => startDialog.current?.close()} onSubmit={async fields => {
          setSaving(true);
          try {
            const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "start", ...fields }) });
            const result = await response.json();
            if (!response.ok) {
              if (response.status === 409) setRefresh(value => value + 1);
              throw new Error(result.error);
            }
            refreshData();
            startDialog.current?.close();
            resume(fields.account);
          } finally { setSaving(false); }
        }} />}
    </ReportDialog>
    {log && logAccount && <StatementDrawer key={`${logAccount}/${log}`} account={logAccount} statement={log}
      accountName={data?.accounts.find(row => row.code === logAccount)?.name}
      onClose={() => navigate({ log: "", logAccount: "" }, true)} />}
  </section>;
}

function StartStatement({ account, saving, onCancel, onSubmit }: {
  account: AccountSummary; saving: boolean; onCancel: () => void;
  onSubmit: (fields: { account: string; start: string; end: string; opening: number; ending: number }) => Promise<void>;
}) {
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const start = account.last_statement_end
    ? new Date(Date.parse(account.last_statement_end) + 86400000).toISOString().slice(0, 10) : undefined;
  const today = todayChicago();
  useEffect(() => {
    form.current?.querySelector<HTMLInputElement>(start ? 'input[name="end"]' : 'input[name="start"]')?.focus();
  }, [start]);
  return <form ref={form} onSubmit={async event => {
    event.preventDefault();
    if (saving) return;
    const fields = new FormData(event.currentTarget);
    try {
      setError("");
      await onSubmit({ account: account.code, start: String(fields.get("start")), end: String(fields.get("end")),
        opening: statementCents(String(fields.get("opening"))), ending: statementCents(String(fields.get("ending"))) });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The reconciliation could not be started.");
    }
  }}>
    {error && <p className="reconcile-error" role="alert">{error}</p>}
    <fieldset disabled={saving}>
      <legend className="reconcile-dialog-account">{account.code} {account.name}</legend>
      <div key={start ?? ""} className="reconcile-setup-fields">
        <InputField label="Statement start" name="start" type="date" required defaultValue={start} readOnly={!!start} />
        <InputField label="Statement end" name="end" type="date" required min={start} defaultValue={start && start > today ? start : today} />
        <InputField label="Beginning balance" name="opening" inputMode="decimal" required placeholder="0.00"
          defaultValue={account.last_ending_cents === null ? undefined : (account.last_ending_cents / 100).toFixed(2)} readOnly={!!start} />
        <InputField label="Ending balance" name="ending" inputMode="decimal" required />
      </div>
    </fieldset>
    <div className="report-dialog-actions">
      <Button onClick={onCancel} disabled={saving}>Cancel</Button>
      <Button variant="primary" type="submit" disabled={saving}>{saving ? "Starting…" : "Start reconciliation"}</Button>
    </div>
  </form>;
}

function StatementDrawer({ account, accountName, statement, onClose }: {
  account: string; accountName?: string; statement: string; onClose: () => void;
}) {
  const id = useId();
  const [session, setSession] = useState<Session>();
  const read = useReportRead();
  const { filters, setFilters } = useSidebarFilters();
  const list = useSidebarRecords<ReconciliationGroup>({ url: appendSidebarFilters(`/api/reports/sidebar?${new URLSearchParams({ kind: "statement", account, statement })}`,
    { ...filters, side: "all", offset: "", outcome: "all" }), getId: statementGroupId });
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ view: "log", account, statement });
    read<{ session: Session }>(`${endpoint}?${query}`).then(result => {
      if (!controller.signal.aborted) setSession(result.session);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "The statement could not be loaded.");
    });
    return () => controller.abort();
  }, [account, statement, read]);
  const totals = session ? reconciliationTotals(session) : null;
  const dateBased = session?.reconciliation_basis === "payment_date";
  return <DetailDrawer titleId={id} className="journal-drawer reconciliation-detail" onClose={onClose}>
    <header className="drill-header"><div className="drill-heading"><h2 id={id}>{accountName ?? account}</h2>
      {session && <div>{formatDate(session.statement_start)} to {formatDate(session.statement_end)}</div>}</div>
      <DrawerExportButton disabled={list.pending || list.error || list.exporting} exporting={list.exporting} onClick={() => {
        void list.exportRecords(groups => downloadTableExcel(accountName ?? account, ["Reconciled transactions"],
          [{ label: "Entry #", width: 12 }, { label: "Transaction", width: 50 }, { label: "Date", width: 16, date: true }, { label: "Amount", width: 16, currency: true }, { label: "Airtable Link", width: 16, linkLabel: "Open Airtable" }, { label: "Ledger Link", width: 16, linkLabel: "Open Ledger" }],
          groups.flatMap(group => group.lines.map(line => [formatJournalNumber(line.entry_number, line.reversal), line.description, line.payment_date ?? line.entry_date, line.amount_cents / 100, safeAuditLink(line.audit_link), journalLedgerUrl(line.entry_number, line.entry_date)]))));
      }} />
      <button data-drawer-close type="button" className="drill-icon-button drill-close" aria-label="Close completed statement" onClick={onClose}>×</button>
    </header>
    {session && totals ? <>
      {dateBased && <p className="sidebar-context-label">Payment-date run</p>}
      <dl className="reconcile-dialog-balances">
        <div><dt>Beginning balance</dt><dd>{money(session.opening_cents)}</dd></div>
        <div><dt>{dateBased ? "Calculated ending balance" : "Ending balance"}</dt><dd>{money(session.ending_cents)}</dd></div>
        <div><dt>{dateBased ? "Statement comparison" : "Difference"}</dt><dd>{dateBased ? "Pending" : money(totals.difference)}</dd></div>
      </dl>
      <h3>Reconciled transactions <span>{totals.count}</span></h3>
      <div ref={list.scrollRef} className="drill-activity-scroll" tabIndex={0} role="region" aria-label="Reconciled transactions">
        <SidebarRecordFilters filters={filters} onChange={setFilters} options={list.options} showSide={false} />
        {!list.pending && !list.error && <SidebarRecordSummary total={list.total} summary={list.summary} />}
        {!!list.records.length && <table>
          <thead><tr><th scope="col">Transaction</th><th scope="col" className="reconcile-detail-amount">Amount</th></tr></thead>
          <tbody>{list.records.map(group => {
            const line = group.lines[0];
            const audit = safeAuditLink(line.audit_link);
            return <tr key={group.key}><td>
              {group.lines.length > 1 ? <details className="reconcile-history-split">
                <summary>{line.counterparty || "Split payment"} · {group.lines.length} lines</summary>
                <ul>{group.lines.map(part => <li key={part.line_id}>
                  <a href={journalLedgerHref(part.entry_number, part.entry_date)}>{formatJournalNumber(part.entry_number, part.reversal)}</a>
                  {" "}{part.rule_code && `${part.rule_code} · `}{part.description} · {money(part.amount_cents)}
                </li>)}</ul>
              </details> : <strong>{line.description}</strong>}
              <small>{formatDate(line.payment_date ?? line.entry_date)}
                {group.lines.length === 1 && ` · Entry ${formatJournalNumber(line.entry_number, line.reversal)}`}
                {line.reference_number && ` · ${line.reference_number}`}
                {audit && <> · <a href={audit} target="_blank" rel="noreferrer">Airtable</a></>}
              </small>
            </td><td className="reconcile-detail-amount">{money(group.amount)}</td></tr>;
          })}</tbody>
        </table>}
        <SidebarRecordsFooter state={list} />
      </div>
    </> : <p className="drill-state" role={error ? "alert" : "status"}>{error || "Loading completed statement…"}</p>}
  </DetailDrawer>;
}
