"use client";

import { useEffect, useId, useMemo, useState } from "react";
import type { AccountActivityCache } from "@/lib/reports/account-activity-client";
import { formatJournalNumber, formatReportAmount } from "@/lib/format";
import { activityFiltered, dayBefore, lineTotals, naturalNet, rangeMonths } from "@/lib/reports/account-activity";
import type { ActivityFilters, DrillRange } from "@/lib/reports/account-activity";
import { branchLabel } from "@/lib/reports/branch";
import { downloadTableExcel } from "@/lib/reports/export-excel";
import { formatDate } from "@/lib/reports/report-utils";
import { ReportLink } from "./ReportNavigation";
import { SearchableSelect } from "./SearchableSelect";
import { FilterBar, SearchField } from "./FilterControls";
import { journalLedgerHref, journalLedgerUrl, ledgerHref, safeAuditLink } from "./ledger-table-utils";
import { useAccountActivity } from "./useAccountActivity";
import { useDrawerUrl } from "./useDrawerUrl";
import { DetailDrawer, DrawerExportButton } from "./DetailDrawer";

/** The row a drill-down opens from. `lineId` highlights one ledger line in the list. */
export type DrillTarget = { code: string; label: string; context?: string; lineId?: string };

const money = (amountCents: number) => formatReportAmount(amountCents / 100);
const percent = (value: number | null) => value == null ? "N/A" : `${value > 0 ? "+" : ""}${(value * 100).toFixed(1)}%`;

function Icon({ path }: { path: string }) {
  return <svg className="drill-icon" viewBox="0 0 24 24" aria-hidden="true"><path d={path} /></svg>;
}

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
  const { params, update } = useDrawerUrl();
  const side = params.get("detailSide");
  const query = params.get("detailQuery") ?? "", month = params.get("detailMonth") ?? "", offset = params.get("detailOffset") ?? "";
  const [search, setSearch] = useState(query);
  useEffect(() => setSearch(query), [query]);
  useEffect(() => {
    if (search.trim() === query) return;
    const timer = window.setTimeout(() => update({ detailQuery: search.trim() }, true), 300);
    return () => window.clearTimeout(timer);
  }, [search, query, update]);
  const filters = useMemo<ActivityFilters>(() => ({
    query, month, offset, side: side === "debit" || side === "credit" ? side : "all",
  }), [query, month, offset, side]);
  const { mode, from, to, branch } = range;
  const scope = useMemo(() => ({ account: target.code, mode, from, to, branch }), [target.code, mode, from, to, branch]);
  const { summary, retrySummary, page: listed, error, pending, loadMore, scrollRef, sentinelRef } = useAccountActivity(cache, scope, filters);

  const data = summary.value;
  const net = data ? naturalNet(data.debit, data.credit, data.account.normalBalance) : 0;
  const previousNet = data?.previous?.net;
  const changePercent = previousNet ? (net - previousNet) / Math.abs(previousNet) : null;
  const visible = listed?.lines ?? [];
  const totals = lineTotals(visible);
  const filtered = activityFiltered(filters);
  const index = accounts.findIndex(account => account.code === target.code);
  const previousAccount = index > 0 ? accounts[index - 1] : null;
  const nextAccount = index >= 0 && index < accounts.length - 1 ? accounts[index + 1] : null;
  const title = data ? `${data.account.code} ${data.account.name}` : target.label;
  const lineMonths = rangeMonths(from, to);
  const offsetOptions = data?.facets.offsets ?? [];
  const set = (patch: Partial<ActivityFilters>) => update({
    ...("query" in patch ? { detailQuery: patch.query?.trim() } : {}),
    ...("month" in patch ? { detailMonth: patch.month } : {}),
    ...("offset" in patch ? { detailOffset: patch.offset } : {}),
    ...("side" in patch ? { detailSide: patch.side === "all" ? null : patch.side } : {}),
  }, true);

  const exportView = () => {
    const context = [
      target.context ?? "Account activity",
      `${from} to ${to} | ${branchLabel(branch)} | USD`,
      [filters.query && `Search - ${filters.query.trim()}`, filters.month && `Month - ${filters.month}`,
        filters.offset && `Offset - ${offsetOptions.find(({ key }) => key === filters.offset)?.label ?? filters.offset}`,
        filters.side !== "all" && `Side - ${filters.side}`].filter(Boolean).join(" | ") || "All activity in selected period",
      ...(data ? [`Visible net - ${money(naturalNet(totals.debit, totals.credit, data.account.normalBalance))}`] : []),
      ...(listed?.nextCursor ? [`Export covers ${visible.length.toLocaleString("en-US")} loaded rows. More rows match the filters.`] : []),
    ];
    downloadTableExcel(title, context, [
      { label: "Entry #", width: 12 }, { label: "Source record name", width: 46, wrap: true },
      { label: "Debit", width: 16, currency: true }, { label: "Credit", width: 16, currency: true },
      { label: "Client", width: 24, wrap: true }, { label: "Vendor", width: 24, wrap: true }, { label: "Reference #", width: 20 },
      { label: "Date", width: 16, date: true }, { label: "Airtable Link", width: 16, linkLabel: "Open Airtable" },
      { label: "Ledger Link", width: 16, linkLabel: "Open Ledger" },
    ], visible.map(line => [
      formatJournalNumber(line.entry, line.isReversal), line.sourceRecordName, line.debit / 100, line.credit / 100,
      line.clientNames?.join(", "), line.vendorNames?.join(", "), line.referenceNumber, line.date, safeAuditLink(line.auditLink), journalLedgerUrl(line.entry, line.date),
    ]), [["Visible totals", null, totals.debit / 100, totals.credit / 100]]);
  };

  return (
    <DetailDrawer titleId={`${id}-title`} className="account-drawer" onClose={onClose}>
        <header className="drill-header">
          <div className="drill-heading" ref={scrollRef}>
            {target.context && <p className="drill-eyebrow" title={target.context}>{target.context}</p>}
            <h2 id={`${id}-title`} title={title}>{title}</h2>
          </div>
          <DrawerExportButton disabled={!listed || search.trim() !== query} onClick={exportView} />
          {accounts.length > 1 && <>
            <button type="button" className="drill-icon-button" aria-label={previousAccount ? `Previous account: ${previousAccount.label}` : "No previous account"} disabled={!previousAccount} onClick={() => previousAccount && onSelect(previousAccount)}><Icon path="M18 15l-6-6-6 6" /></button>
            <button type="button" className="drill-icon-button" aria-label={nextAccount ? `Next account: ${nextAccount.label}` : "No next account"} disabled={!nextAccount} onClick={() => nextAccount && onSelect(nextAccount)}><Icon path="M6 9l6 6 6-6" /></button>
          </>}
          <button data-drawer-close type="button" className="drill-icon-button drill-close" aria-label="Close account details" onClick={onClose}><Icon path="M6 6l12 12M18 6L6 18" /></button>
        </header>

        <section className="drill-analytics" aria-label="Account summary" tabIndex={0} aria-busy={!data && !summary.error}>
          {summary.error ? <LoadError label="Account totals" onRetry={retrySummary} /> : data ? <>
            <div className="drill-tiles">
              {data.mode === "balance" ? <>
                <div className="drill-tile"><span>Opening · {formatDate(dayBefore(data.from))}</span><strong>{money(data.opening ?? 0)}</strong></div>
                <div className="drill-tile"><span>Debits</span><strong>{money(data.debit)}</strong><small>{data.facets.debitLines.toLocaleString("en-US")} lines</small></div>
                <div className="drill-tile"><span>Credits</span><strong>{money(data.credit)}</strong><small>{data.facets.creditLines.toLocaleString("en-US")} lines</small></div>
                <div className="drill-tile is-result"><span>Closing · {formatDate(data.to)}</span><strong>{money((data.opening ?? 0) + net)}</strong></div>
              </> : <>
                <div className="drill-tile"><span>Net activity</span><strong>{money(net)}</strong><small>{data.account.normalBalance === "credit" ? "Credit" : "Debit"}-normal account</small></div>
                <div className="drill-tile"><span>vs same dates {data.previous?.from.slice(0, 4)}</span><strong>{percent(changePercent)}</strong><small>Prior {money(data.previous?.net ?? 0)}</small></div>
                <div className="drill-tile"><span>Posted lines</span><strong>{data.facets.lineCount.toLocaleString("en-US")}</strong><small>{data.facets.debitLines.toLocaleString("en-US")} debits / {data.facets.creditLines.toLocaleString("en-US")} credits</small></div>
                <div className="drill-tile"><span>Avg per month</span><strong>{money(lineMonths.length ? Math.round(net / lineMonths.length) : 0)}</strong><small>{lineMonths.length} months</small></div>
              </>}
            </div>
          </> : <div className="drill-summary-loading" role="status"><span className="report-spinner" aria-hidden="true" /><span>Loading account totals...</span></div>}
        </section>

          <FilterBar className="drill-filters" role="search" label="Filter ledger lines">
            <SearchField label="Search lines" placeholder="Entry, name or reference" value={search} maxLength={200} onChange={setSearch} onBlur={() => set({ query: search })} />
            <SearchableSelect label="Month" value={filters.month} onChange={value => set({ month: value })} options={[{ value: "", label: "All months" }, ...lineMonths.map(month => ({ value: month.key, label: month.name }))]} className="drill-filter-field" />
            <SearchableSelect label="Offsetting account" value={filters.offset} onChange={value => set({ offset: value })} options={[{ value: "", label: "All offsetting accounts" }, ...offsetOptions.map(({ key, label }) => ({ value: key, label }))]} disabled={!data} className="drill-filter-field" />
            <SearchableSelect label="Entry side" value={filters.side} options={[{ value: "all", label: "All entries" }, { value: "debit", label: "Debits" }, { value: "credit", label: "Credits" }]} onChange={side => set({ side: side as ActivityFilters["side"] })} className="drill-filter-field" />
          </FilterBar>

        {!listed && error ? <LoadError label="Ledger lines" onRetry={loadMore} /> : !listed ? <section className="drill-lines drill-lines-loading" role="status" aria-label="Loading ledger lines" aria-busy="true"><span className="report-spinner" aria-hidden="true" /><span>Loading ledger lines...</span></section> : <>
          <div className="drill-status" role="status">
            <span><strong>{visible.length.toLocaleString("en-US")} {filtered ? "matching lines" : "lines"}{listed.nextCursor ? " loaded" : ""}</strong></span>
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
                {visible.length === 0 ? <tr><td colSpan={9} className="drill-empty">{filtered ? "No lines match these filters." : "No posted lines for this account in these dates."}</td></tr> : visible.map(line => {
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
            {listed.nextCursor && <div className="drill-page-loader" ref={sentinelRef}>
              {error ? <span role="alert">More lines could not be loaded.</span> : pending && <span role="status">Loading more lines...</span>}
              {!pending && <button type="button" className="btn btn-quiet" onClick={loadMore}>{error ? "Try again" : "Load more"}</button>}
            </div>}
          </div>

          <footer className="drill-footer">
            <span>Debits <strong>{money(totals.debit)}</strong></span>
            <span>Credits <strong>{money(totals.credit)}</strong></span>
            {data && <span>Net <strong>{money(naturalNet(totals.debit, totals.credit, data.account.normalBalance))}</strong></span>}
            {!filtered && !listed.nextCursor && data && totals.debit === data.debit && totals.credit === data.credit && <span className="drill-ties">✓ Lines tie to the trial balance</span>}
            <ReportLink className="btn btn-quiet drill-ledger-link" href={`/general-ledger${ledgerHref({ from, to, account: target.code, branch })}`}>Open in General Ledger</ReportLink>
          </footer>
        </>}
    </DetailDrawer>
  );
}

function LoadError({ label, onRetry }: { label: string; onRetry: () => void }) {
  return <div className="drill-state" role="alert"><p>{label} could not be loaded.</p><button type="button" className="btn btn-quiet" onClick={onRetry}>Try again</button></div>;
}
