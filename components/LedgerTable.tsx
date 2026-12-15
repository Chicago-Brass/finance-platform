"use client";

import { DataTable, ColumnHeader } from "./DataTable";
import { Button } from "./Button";
import { useMemo } from "react";
import type { LedgerAccountFilters, LedgerAccountOption, LedgerRow, TbRow } from "@/lib/reports/ledger";
import { formatJournalNumber, formatReportAmount } from "@/lib/format";
import { startOfYear } from "@/lib/dates";
import { formatDate } from "@/lib/reports/report-utils";
import { useDrawerUrl } from "./useDrawerUrl";
import { AccountDrawer } from "./AccountDrawer";
import type { DrillTarget } from "./AccountDrawer";
import { AccountPill } from "./AccountPill";
import { ReportIcon } from "./ReportIcons";
import { ReportLink } from "./ReportNavigation";
import { ACCOUNT_TYPES, filterTrialAccounts, ledgerHref, moneyTotal, safeAuditLink } from "./ledger-table-utils";
import "./ledger-tables.css";

export function TrialBalanceTable({ rows, asOf, branch, query = "", type = "all" }: { rows: TbRow[]; asOf?: string; branch?: string; query?: string; type?: string }) {
  const visible = useMemo(() => filterTrialAccounts(rows, query, type), [rows, query, type]);
  const { params, update } = useDrawerUrl();
  const accounts = useMemo(() => visible.map(row => ({
    code: row.account_number,
    label: [row.account_number, row.account_name].filter(Boolean).join(" "),
    context: "Trial Balance",
  })), [visible]);
  const target = accounts.find(account => account.code === params.get("detailAccount"));
  const setTarget = (value: DrillTarget | null) => update({
    ...(value && asOf ? { to: asOf } : {}), detailAccount: value?.code, detailQuery: null,
    detailMonth: null, detailOffset: null, detailSide: null, detailLineAccount: null, detailOutcome: null,
  }, !value);
  const debit = moneyTotal(rows.map(row => row.total_debit));
  const credit = moneyTotal(rows.map(row => row.total_credit));
  const balanced = Math.round(debit * 100) === Math.round(credit * 100);
  const searching = query.trim() !== "";
  const filtered = searching || type !== "all";
  return (
    <section className="statement-panel ledger-table-panel" aria-label="Trial Balance accounts">
      <div className="table-wrap ledger-scroll" tabIndex={0} role="region" aria-label="Trial Balance table">
        <DataTable className="fin-table ledger-data-table trial-balance-table">
          <colgroup><col className="ledger-account-col" /><col className="ledger-type-col" /><col className="ledger-money-col" /><col className="ledger-money-col" /><col className="ledger-money-col" /></colgroup>
          <thead><tr><ColumnHeader scope="col" className="label-cell">Account</ColumnHeader><ColumnHeader scope="col" className="label-cell">Type</ColumnHeader><ColumnHeader scope="col" className="num-cell">Debits</ColumnHeader><ColumnHeader scope="col" className="num-cell">Credits</ColumnHeader><ColumnHeader scope="col" className="num-cell">Balance</ColumnHeader></tr></thead>
          <tbody>{visible.length === 0 ? <tr><td colSpan={5} className="ledger-empty">No accounts match these display filters.</td></tr> : visible.map((row, index) => {
            const account = accounts[index];
            return <tr key={account.code} className={asOf ? "row-account trial-account-row" : "row-account"} onClick={asOf ? event => {
              if (event.defaultPrevented || (event.target as Element).closest("button, a") || window.getSelection()?.toString()) return;
              event.currentTarget.querySelector("button")?.focus();
              setTarget(account);
            } : undefined}>
              <th scope="row" className="label-cell">{asOf ? (
                <button type="button" className="drill-trigger" aria-haspopup="dialog" aria-expanded={target?.code === account.code} title={`Open ${account.label} details`} onClick={() => setTarget(account)}>
                  <AccountPill code={account.code} name={row.account_name} />
                </button>
              ) : <AccountPill code={account.code} name={row.account_name} />}</th>
              <td className="label-cell"><span className="ledger-type-label">{ACCOUNT_TYPES[row.account_type] ?? row.account_type}</span>{row.account_subtype && <small className="ledger-subtype">{row.account_subtype.replaceAll("_", " ")}</small>}</td>
              <td className="num-cell">{formatReportAmount(Number(row.total_debit))}</td>
              <td className="num-cell">{formatReportAmount(Number(row.total_credit))}</td>
              <td className="num-cell">{formatReportAmount(Number(row.balance))}</td>
            </tr>;
          })}</tbody>
          {!searching && <tfoot><tr><th scope="row" className="label-cell">All-account totals</th><td /><td className="num-cell">{formatReportAmount(debit)}</td><td className="num-cell">{formatReportAmount(credit)}</td><td /></tr></tfoot>}
        </DataTable>
      </div>
      <footer className="report-status ledger-table-footer">{!searching && <span className={balanced ? "" : "ledger-balance-warning"}>{balanced && <ReportIcon name="check" />}{balanced ? "Debits = Credits" : `Debits and credits differ by ${formatReportAmount(Math.abs(debit - credit))}`}</span>}<span role="status">Showing {visible.length} of {rows.length} accounts</span>{filtered && !searching && <span>Totals include all accounts.</span>}</footer>
      {asOf && target && <AccountDrawer key={target.code} target={target} range={{ mode: "balance", from: startOfYear(asOf), to: asOf, branch }} accounts={accounts} onSelect={setTarget} onClose={() => setTarget(null)} />}
    </section>
  );
}

export function LedgerLinesTable({ rows, accounts = [], entryNumber, onOpenJournal }: {
  rows: LedgerRow[]; accounts?: LedgerAccountOption[]; entryNumber?: number;
  onOpenJournal: (entryNumber: number, lineId: string) => void;
}) {
  const accountNames = new Map(accounts.map(account => [account.account_number, account.account_name]));
  return (
    <DataTable className="fin-table ledger-data-table general-ledger-table">
      <colgroup><col className="ledger-date-col" /><col className="ledger-account-col" /><col className="ledger-offset-col" /><col className="ledger-money-col" /><col className="ledger-money-col" /><col className="ledger-notes-col" /><col className="ledger-audit-col" /></colgroup>
      <thead><tr><ColumnHeader scope="col" className="label-cell">Date</ColumnHeader><ColumnHeader scope="col" className="label-cell">Account</ColumnHeader><ColumnHeader scope="col" className="label-cell">Offsetting account</ColumnHeader><ColumnHeader scope="col" className="num-cell">Debit</ColumnHeader><ColumnHeader scope="col" className="num-cell">Credit</ColumnHeader><ColumnHeader scope="col" className="label-cell">Notes</ColumnHeader><ColumnHeader scope="col" className="label-cell">Audit link</ColumnHeader></tr></thead>
      <tbody>{rows.length === 0 ? <tr><td colSpan={7} className="ledger-empty">No posted journal lines match the selected dates and filters.</td></tr> : rows.map(row => {
        const auditLink = safeAuditLink(row.audit_link);
        const drilled = entryNumber === row.entry_number;
        return <tr key={row.line_id} className={`row-account ledger-entry-row${drilled ? " is-drilled" : ""}`} tabIndex={0} aria-label={`Open journal entry ${formatJournalNumber(row.entry_number, !!row.reverses_entry_id)}, ${row.account_number} ${row.account_name}`} aria-haspopup="dialog" aria-expanded={drilled} onClick={event => {
          if ((event.target as HTMLElement).closest("a,button,input,select,textarea")) return;
          event.currentTarget.focus();
          onOpenJournal(row.entry_number, String(row.line_id));
        }} onKeyDown={event => {
          if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
          event.preventDefault();
          onOpenJournal(row.entry_number, String(row.line_id));
        }}><td className="label-cell ledger-date-cell"><time dateTime={row.date}>{formatDate(row.date)}</time><small>Entry {formatJournalNumber(row.entry_number, !!row.reverses_entry_id)}</small></td><th scope="row" className="label-cell"><AccountPill code={row.account_number} name={row.account_name} /></th><td className="label-cell">{row.offset_is_split ? <div className="ledger-offset-accounts">{(row.offsetting_account_number?.split(", ") ?? []).map(code => <AccountPill key={code} code={code} name={accountNames.get(code) ?? null} />)}</div> : <AccountPill code={row.offsetting_account_number} name={row.offsetting_account_name} />}</td><td className="num-cell">{formatReportAmount(Number(row.debit))}</td><td className="num-cell">{formatReportAmount(Number(row.credit))}</td><td className="label-cell ledger-notes-cell">{row.notes || <span className="ledger-muted">-</span>}</td><td className="label-cell">{auditLink ? <a href={auditLink} target="_blank" rel="noopener noreferrer" className="ledger-audit-link">Open<ReportIcon name="arrowUp" /></a> : <span className="ledger-muted">{row.audit_link || "-"}</span>}</td></tr>;
      })}</tbody>
    </DataTable>
  );
}

export function GeneralLedgerTable({ rows, accounts = [], from, to, page, pageSize, hasNext, total, countPending = false, entryNumber, onOpenJournal, ...filters }: LedgerAccountFilters & { rows: LedgerRow[]; accounts?: LedgerAccountOption[]; from: string; to: string; page: number; pageSize: number; hasNext: boolean; total?: number; countPending?: boolean; entryNumber?: number; onOpenJournal: (entryNumber: number, lineId: string) => void }) {
  const first = (page - 1) * pageSize + 1;
  return (
    <section className="statement-panel ledger-table-panel" aria-label="General Ledger records">
      <div className="table-wrap ledger-scroll" tabIndex={0} role="region" aria-label="General Ledger table">
        <LedgerLinesTable rows={rows} accounts={accounts} entryNumber={entryNumber} onOpenJournal={onOpenJournal} />
      </div>
      <footer className="ledger-pagination"><div className="ledger-page-status" role="status" aria-busy={countPending}>Showing {rows.length ? `${first.toLocaleString("en-US")}-${(first + rows.length - 1).toLocaleString("en-US")}` : "0"}{total !== undefined ? ` of ${total.toLocaleString("en-US")} records` : countPending ? " of ... records" : " records (total unavailable)"}</div><nav className="ledger-page-links" aria-label="Ledger pagination">{page > 1 ? <ReportLink className="btn btn-quiet" href={ledgerHref({ from, to, ...filters, page: page - 1 })} rel="prev"><ReportIcon name="chevronRight" className="ledger-previous-icon" />Previous</ReportLink> : <Button disabled><ReportIcon name="chevronRight" className="ledger-previous-icon" />Previous</Button>}<span className="ledger-page-number" aria-current="page">Page {page}</span>{hasNext ? <ReportLink className="btn btn-quiet" href={ledgerHref({ from, to, ...filters, page: page + 1 })} rel="next">Next<ReportIcon name="chevronRight" /></ReportLink> : <Button disabled>Next<ReportIcon name="chevronRight" /></Button>}</nav></footer>
    </section>
  );
}
