"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { readAccountActivity, readAccountActivityExport } from "@/lib/reports/account-activity-client";
import type { AccountActivityCache } from "@/lib/reports/account-activity-client";
import { formatJournalNumber, formatReportAmount } from "@/lib/format";
import { activityFiltered, dayBefore, filterActivityLines, lineTotals, naturalNet, offsetKey, offsetLabel, rangeMonths, summarizeActivity } from "@/lib/reports/account-activity";
import type { AccountActivityParts, ActivityFilters, DrillRange } from "@/lib/reports/account-activity";
import { branchLabel } from "@/lib/reports/branch";
import { downloadTableExcel } from "@/lib/reports/export-excel";
import { formatDate } from "@/lib/reports/report-utils";
import { ReportLink } from "./ReportNavigation";
import { SearchableSelect } from "./SearchableSelect";
import { FilterBar, SearchField } from "./FilterControls";
import { journalLedgerHref, journalLedgerUrl, ledgerHref, safeAuditLink } from "./ledger-table-utils";
import { useDrawerUrl } from "./useDrawerUrl";
import { DetailDrawer, DrawerExportButton } from "./DetailDrawer";

/** The row a drill-down opens from. `lineId` highlights one ledger line in the list. */
export type DrillTarget = { code: string; label: string; context?: string; lineId?: string };

const money = (amountCents: number) => formatReportAmount(amountCents / 100);
const percent = (value: number | null) => value == null ? "N/A" : `${value > 0 ? "+" : ""}${(value * 100).toFixed(1)}%`;

function Icon({ path }: { path: string }) {
  return <svg className="drill-icon" viewBox="0 0 24 24" aria-hidden="true"><path d={path} /></svg>;
}

type Load = { key: string; cache: AccountActivityCache; summary?: AccountActivityParts["summary"]; lines?: AccountActivityParts["lines"]; summaryError?: boolean; linesError?: boolean };

/**
 * Slide-over drill-down for one account: compact totals, filters and posted lines behind the row.
 * It renders above the page and closes with Escape, the close button or a click on the backdrop.
 */
export function AccountDrawer({ target, range, cache, accounts = [], onSelect, onClose }: {
  target: DrillTarget;
  range: DrillRange;
  cache: AccountActivityCache;
  accounts?: DrillTarget[];
  onSelect: (target: DrillTarget) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [load, setLoad] = useState<Load | null>(null);
  const { params, update } = useDrawerUrl();
  const side = params.get("detailSide");
  const query = params.get("detailQuery") ?? "", month = params.get("detailMonth") ?? "", offset = params.get("detailOffset") ?? "";
  const [search, setSearch] = useState(query);
  useEffect(() => setSearch(query), [query]);
  const filters = useMemo<ActivityFilters>(() => ({ query: search, month, offset, side: side === "debit" || side === "credit" ? side : "all" }), [search, month, offset, side]);
  const [attempt, setAttempt] = useState(0);
  const { mode, from, to, branch } = range;
  const key = `${target.code}|${mode}|${from}|${to}|${attempt}${branch ? `|${branch}` : ""}`;

  useEffect(() => {
    const controller = new AbortController();
    setLoad({ key, cache });
    for (const section of ["summary", "lines"] as const) {
      readAccountActivity(cache, { account: target.code, mode, from, to, ...(branch ? { branch } : {}) }, section, controller.signal)
        .then(data => { if (!controller.signal.aborted) setLoad(previous => previous?.key === key ? { ...previous, [section]: data } : previous); })
        .catch(() => { if (!controller.signal.aborted) setLoad(previous => previous?.key === key ? { ...previous, [`${section}Error`]: true } : previous); });
    }
    return () => controller.abort();
  }, [key, target.code, mode, from, to, branch, cache]);

  const current = load?.key === key && load.cache === cache ? load : null;
  const listed = current?.lines;
  const lines = listed?.lines ?? [];
  const data = useMemo(() => current?.summary ? { ...current.summary, lines, truncated: listed?.truncated ?? true } : null, [current?.summary, listed]);
  const summary = useMemo(() => data ? summarizeActivity(data) : null, [data]);
  const visible = useMemo(() => filterActivityLines(listed?.lines ?? [], filters), [listed, filters]);
  const totals = lineTotals(visible);
  const filtered = activityFiltered(filters);
  const index = accounts.findIndex(account => account.code === target.code);
  const previousAccount = index > 0 ? accounts[index - 1] : null;
  const nextAccount = index >= 0 && index < accounts.length - 1 ? accounts[index + 1] : null;
  const title = data ? `${data.account.code} ${data.account.name}` : target.label;
  const lineMonths = rangeMonths(range.from, range.to);
  const offsetOptions = [...new Map(lines.map(line => [offsetKey(line), offsetLabel(line)])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const set = (patch: Partial<ActivityFilters>) => {
    const next = { ...filters, ...patch };
    update({ detailQuery: next.query, detailMonth: next.month, detailOffset: next.offset, detailSide: next.side === "all" ? null : next.side }, true);
  };

  const exportRequest = useRef<AbortController | null>(null);
  const [exportState, setExportState] = useState<"idle" | "loading" | "error">("idle");
  useEffect(() => {
    setExportState("idle");
    return () => {
      exportRequest.current?.abort();
      exportRequest.current = null;
    };
  }, [key, cache]);

  const exportView = async () => {
    if (!listed || exportRequest.current) return;
    const request = new AbortController();
    exportRequest.current = request;
    setExportState("loading");
    try {
      const exported = listed.truncated
        ? filterActivityLines(await readAccountActivityExport({ account: target.code, mode, from, to, branch }, request.signal), filters)
        : visible;
      if (request.signal.aborted) return;
      const exportTotals = lineTotals(exported);
      const context = [
        target.context ?? "Account activity",
        `${from} to ${to} | ${branchLabel(branch)} | USD`,
        [filters.query && `Search - ${filters.query.trim()}`, filters.month && `Month - ${filters.month}`,
          filters.offset && `Offset - ${offsetOptions.find(([value]) => value === filters.offset)?.[1] ?? filters.offset}`,
          filters.side !== "all" && `Side - ${filters.side}`].filter(Boolean).join(" | ") || "All activity in selected period",
        ...(data ? [`Net activity - ${money(naturalNet(exportTotals.debit, exportTotals.credit, data.account.normalBalance))}`] : []),
      ];
      downloadTableExcel(title, context, [
        { label: "Entry #", width: 12 }, { label: "Source record name", width: 46, wrap: true },
        { label: "Debit", width: 16, currency: true }, { label: "Credit", width: 16, currency: true },
        { label: "Client", width: 24, wrap: true }, { label: "Vendor", width: 24, wrap: true }, { label: "Reference #", width: 20 },
        { label: "Date", width: 16, date: true }, { label: "Airtable Link", width: 16, linkLabel: "Open Airtable" },
        { label: "Ledger Link", width: 16, linkLabel: "Open Ledger" },
      ], exported.map(line => [
        formatJournalNumber(line.entry, line.isReversal), line.sourceRecordName, line.debit / 100, line.credit / 100,
        line.clientNames?.join(", "), line.vendorNames?.join(", "), line.referenceNumber, line.date, safeAuditLink(line.auditLink), journalLedgerUrl(line.entry, line.date),
      ]), [["Total", null, exportTotals.debit / 100, exportTotals.credit / 100]]);
      setExportState("idle");
    } catch {
      if (!request.signal.aborted) setExportState("error");
    } finally {
      if (exportRequest.current === request) exportRequest.current = null;
    }
  };

  return (
    <DetailDrawer titleId={`${id}-title`} className="account-drawer" onClose={onClose}>
        <header className="drill-header">
          <div className="drill-heading">
            {target.context && <p className="drill-eyebrow">{target.context}</p>}
            <h2 id={`${id}-title`} title={title}>{title}</h2>
          </div>
          <DrawerExportButton disabled={!listed || exportState === "loading"} exporting={exportState === "loading"} onClick={exportView} />
          {accounts.length > 1 && <>
            <button type="button" className="drill-icon-button" aria-label={previousAccount ? `Previous account: ${previousAccount.label}` : "No previous account"} disabled={!previousAccount} onClick={() => previousAccount && onSelect(previousAccount)}><Icon path="M18 15l-6-6-6 6" /></button>
            <button type="button" className="drill-icon-button" aria-label={nextAccount ? `Next account: ${nextAccount.label}` : "No next account"} disabled={!nextAccount} onClick={() => nextAccount && onSelect(nextAccount)}><Icon path="M6 9l6 6 6-6" /></button>
          </>}
          <button data-drawer-close type="button" className="drill-icon-button drill-close" aria-label="Close account details" onClick={onClose}><Icon path="M6 6l12 12M18 6L6 18" /></button>
        </header>
        {exportState === "error" && <p className="drill-export-error" role="alert">The export could not be downloaded. Try exporting again.</p>}

        <section className="drill-analytics" aria-label="Account summary" tabIndex={0} aria-busy={!data && !current?.summaryError}>
          {current?.summaryError ? <LoadError label="Account totals" onRetry={() => setAttempt(value => value + 1)} /> : data && summary ? <>
            <div className="drill-tiles">
              {data.mode === "balance" ? <>
                <div className="drill-tile"><span>Opening · {formatDate(dayBefore(data.from))}</span><strong>{money(data.opening ?? 0)}</strong></div>
                <div className="drill-tile"><span>Debits</span><strong>{money(data.debit)}</strong><small>{listed ? `${summary.debitLines} lines` : "Loading lines..."}</small></div>
                <div className="drill-tile"><span>Credits</span><strong>{money(data.credit)}</strong><small>{listed ? `${summary.creditLines} lines` : "Loading lines..."}</small></div>
                <div className="drill-tile is-result"><span>Closing · {formatDate(data.to)}</span><strong>{money(summary.closing ?? 0)}</strong></div>
              </> : <>
                <div className="drill-tile"><span>Net activity</span><strong>{money(summary.net)}</strong><small>{data.account.normalBalance === "credit" ? "Credit" : "Debit"}-normal account</small></div>
                <div className="drill-tile"><span>vs same dates {data.previous?.from.slice(0, 4)}</span><strong>{summary.change ? percent(summary.change.percent) : "N/A"}</strong><small>Prior {money(data.previous?.net ?? 0)}</small></div>
                <div className="drill-tile"><span>Posted lines</span><strong>{listed ? `${lines.length}${listed.truncated ? "+" : ""}` : "Loading..."}</strong><small>{listed ? `${summary.debitLines} debits / ${summary.creditLines} credits` : ""}</small></div>
                <div className="drill-tile"><span>Avg per month</span><strong>{money(summary.averagePerMonth)}</strong><small>{summary.months.length} months</small></div>
              </>}
            </div>
            {listed?.truncated && <p className="drill-warning" role="note">Line counts use the first {lines.length} lines. Summary amounts include all posted lines.</p>}
          </> : <div className="drill-summary-loading" role="status"><span className="report-spinner" aria-hidden="true" /><span>Loading account totals...</span></div>}
        </section>

          <FilterBar className="drill-filters" role="search" label="Filter ledger lines">
            <SearchField label="Search lines" placeholder="Entry, offset or notes" value={search} maxLength={200} onChange={setSearch} onBlur={() => set({ query: search })} />
            <SearchableSelect label="Month" value={filters.month} onChange={value => set({ month: value })} options={[{ value: "", label: "All months" }, ...lineMonths.map(month => ({ value: month.key, label: month.name }))]} className="drill-filter-field" />
            <SearchableSelect label="Offsetting account" value={filters.offset} onChange={value => set({ offset: value })} options={[{ value: "", label: "All offsetting accounts" }, ...offsetOptions.map(([value, label]) => ({ value, label }))]} disabled={!listed} className="drill-filter-field" />
            <SearchableSelect label="Entry side" value={filters.side} options={[{ value: "all", label: "All entries" }, { value: "debit", label: "Debits" }, { value: "credit", label: "Credits" }]} onChange={side => set({ side: side as ActivityFilters["side"] })} className="drill-filter-field" />
          </FilterBar>

        {current?.linesError ? <LoadError label="Ledger lines" onRetry={() => setAttempt(value => value + 1)} /> : !listed ? <section className="drill-lines drill-lines-loading" role="status" aria-label="Loading ledger lines" aria-busy="true"><span className="report-spinner" aria-hidden="true" /><span>Loading ledger lines...</span></section> : <>
          <div className="drill-status" role="status">
            <span><strong>{visible.length} of {lines.length} lines</strong>{filtered ? " match the filters" : ""}</span>
            {filtered && <button type="button" className="drill-link-button" onClick={() => { setSearch(""); set({ query: "", month: "", offset: "", side: "all" }); }}>Clear filters</button>}
          </div>

          <div className="drill-lines" tabIndex={0} role="region" aria-label="Account ledger lines">
            <table className="drill-table">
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
                {visible.length === 0 ? <tr><td colSpan={9} className="drill-empty">{lines.length ? "No lines match these filters." : "No posted lines for this account in these dates."}</td></tr> : visible.map(line => {
                  const audit = safeAuditLink(line.auditLink);
                  const clients = line.clientNames?.join(", ");
                  const vendors = line.vendorNames?.join(", ");
                  return <tr key={line.id} className={line.id === target.lineId ? "is-target" : undefined}>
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
                })}
              </tbody>
            </table>
          </div>

          <footer className="drill-footer">
            <span>Debits <strong>{money(totals.debit)}</strong></span>
            <span>Credits <strong>{money(totals.credit)}</strong></span>
            {data && <span>Net <strong>{money(naturalNet(totals.debit, totals.credit, data.account.normalBalance))}</strong></span>}
            {!filtered && summary?.tiesToTotals && <span className="drill-ties">✓ Lines tie to the trial balance</span>}
            {listed.truncated && <span className="drill-warning">Showing the first {lines.length} lines. Footer totals cover the visible lines only.</span>}
            <ReportLink className="btn btn-quiet drill-ledger-link" href={`/general-ledger${ledgerHref({ from, to, account: target.code, branch })}`}>Open in General Ledger</ReportLink>
          </footer>
        </>}
    </DetailDrawer>
  );
}

function LoadError({ label, onRetry }: { label: string; onRetry: () => void }) {
  return <div className="drill-state" role="alert"><p>{label} could not be loaded.</p><button type="button" className="btn btn-quiet" onClick={onRetry}>Try again</button></div>;
}
