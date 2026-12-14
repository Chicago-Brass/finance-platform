"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { todayChicago } from "@/lib/dates";
import { formatDate } from "@/lib/reports/report-utils";
import { formatJournalNumber, formatReportAmount } from "@/lib/format";
import { useReportQuery, useReportRead, useReportRefresh, useReportRevision } from "./ReportData";
import { SearchableSelect } from "./SearchableSelect";
import { FilterBar, FilterField } from "./FilterControls";
import { DismissibleMenu } from "./DismissibleMenu";
import { CalendarMark } from "./ReportViewControls";
import { initialPeriod, PERIOD_PAGE_SIZE, periodDataRequest, periodMonthParam, periodGroups, periodPresets, periodRange, type PeriodGrouping, type PeriodOverview, type PeriodRange } from "@/lib/periods/ranges";
import type { LedgerAccountOption, LedgerRow } from "@/lib/reports/ledger";
import { LedgerLinesTable } from "./LedgerTable";
import { ledgerEntryParam } from "./ledger-table-utils";
import { useDrawerUrl } from "./useDrawerUrl";
import { DetailDrawer } from "./DetailDrawer";
import type { JournalEntry } from "@/lib/reports/journal-entry";
import { JournalDrawer, JournalEntryDrawer, JournalEntryDetails, JournalFields, JournalLines, JournalSourceAction } from "./JournalEntryDrawer";
import type { ReviewSidebarRecord } from "@/lib/reports/sidebar-bounded-server";
import { useSidebarRecords } from "./useSidebarRecords";
import { SidebarRecordsFooter } from "./SidebarRecords";
import "./period-management.css";

type Period = PeriodOverview & {
  closed_at: string | null;
  closed_by: string | null;
  auto_close_at?: string | null;
};
type Posting = {
  debitAccount: { number?: string; recordId?: string };
  creditAccount: { number?: string; recordId?: string };
  amount: string;
};
type Packet = {
  categories?: {
    ruleCode: string;
    entryKey?: string;
    transactionType: string;
    postings: Posting[];
  }[];
  paymentName?: string;
  source?: { recordName?: string };
  entryDate?: string;
  sourceDate?: string;
};
type ReviewJournal = { id: string; entry_number: number; status: string; description: string; rule_code: string | null };
type Review = {
  id: string;
  kind: string;
  source_table: string;
  source_record_id: string;
  event_type: string;
  accounting_date: string;
  approved_entry_date?: string | null;
  status: string;
  created_at: string;
  reviewed_by: string | null;
  review_reason: string | null;
  last_error: string | null;
  writeback_pending: boolean;
  payload: Packet;
  journals?: ReviewJournal[];
};
type AmountReview = {
  source_table: string;
  source_record_id: string;
  rule_code: string;
  reason: string;
  updated_at: string;
};
type History = {
  id: string;
  action: string;
  actor: string | null;
  reason: string | null;
  created_at: string;
  request_id: string | null;
  details: {
    journalIds?: string[];
    deferredPending?: number;
    accountBalances?: { account_code: string; debit: string; credit: string }[];
  };
};
type Data = {
  canManage: boolean;
  periods: Period[];
  rows: (Review | AmountReview | LedgerRow | History)[];
  accounts?: LedgerAccountOption[];
  total: number;
};
type ReviewDetails = {
  item: Review;
  accounts: { code: string; name: string; airtable_record_id: string | null }[];
  lines: {
    entry_id: string;
    line_no: number;
    account_code: string;
    debit: string;
    credit: string;
  }[];
};
type Action = {
  action: "open" | "close" | "approve" | "reject";
  requestId?: string;
  repairLinks?: boolean;
  label: string;
  month?: string;
  postingDate?: string;
};
const requestParam = (value: string | null) => value && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ? value : undefined;
const periodTabs = [
  { id: "posted", label: "Posted journals" },
  { id: "pending", label: "Pending review" },
  { id: "amount-adjustments", label: "Amount adjustments" },
  { id: "history", label: "History" },
] as const;
type PeriodTab = (typeof periodTabs)[number]["id"];

const monthLabel = (month: string) =>
  new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${month}T12:00:00Z`));
const stamp = (date: string | null) =>
  date
    ? new Intl.DateTimeFormat("en-US", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "America/Chicago",
      }).format(new Date(date)) + " CT"
    : "-";
const titleCase = (value: string) => value.split("_").join(" ");

export function PeriodStatusPill({ status }: { status: string }) {
  const state = status === "open" ? "open" : status === "mixed" ? "mixed" : "closed";
  return <span className={`period-badge ${state}`}>{state === "open" ? "Open" : state === "mixed" ? "Mixed" : "Closed"}</span>;
}

function canRetryReviewLinks(status: string, writebackPending: boolean) {
  return writebackPending && (status === "posted" || status === "rejected");
}

function reviewAction(row: Review): Action {
  const repairLinks = canRetryReviewLinks(row.status, row.writeback_pending);
  return {
    action: row.status === "rejected" ? "reject" : "approve",
    requestId: row.id,
    month: row.accounting_date.slice(0, 7) + "-01",
    label: repairLinks ? "Repair Airtable links" : "Approve posting",
    repairLinks,
  };
}

export function PeriodReviewActions({ status, writebackPending, canManage, onView, onAllow }: {
  status: string; writebackPending: boolean; canManage: boolean; onView: () => void; onAllow: () => void;
}) {
  return <div className="period-row-actions"><button type="button" className="btn btn-quiet" onClick={onView}>{status === "pending" && canManage ? "Review" : "View"}</button>
    {canManage && canRetryReviewLinks(status, writebackPending) && <button type="button" className="btn btn-primary" onClick={onAllow}>Retry links</button>}
  </div>;
}

export function ReviewPostingControls({ originalDate, today, busy, error, onApprove }: {
  originalDate: string; today: string; busy: boolean; error: string;
  onApprove: (reason: string, postingDate?: string) => void;
}) {
  const [move, setMove] = useState(false);
  const [date, setDate] = useState(today);
  const [reason, setReason] = useState("");
  const sameMonth = move && date.slice(0, 7) === originalDate.slice(0, 7);
  return <form className="period-review-controls" onSubmit={event => {
    event.preventDefault();
    if (!busy && reason.trim() && (!move || (date && !sameMonth))) onApprove(reason.trim(), move ? date : undefined);
  }}>
    <h3>Posting review</h3>
    <fieldset disabled={busy}>
      <legend>Posting date</legend>
      <label><input type="radio" name="review-posting-mode" checked={!move} onChange={() => setMove(false)} /> Keep {formatDate(originalDate)}</label>
      <label><input type="radio" name="review-posting-mode" checked={move} onChange={() => setMove(true)} /> Post in a different open month</label>
      {move && <FilterField label="New posting date" htmlFor="review-posting-date">
        <input id="review-posting-date" type="date" value={date} onChange={event => setDate(event.target.value)} required />
      </FilterField>}
      {sameMonth && <p role="status">Choose a date in a different month.</p>}
    </fieldset>
    <FilterField label="Reason" htmlFor="review-posting-reason">
      <textarea id="review-posting-reason" value={reason} onChange={event => setReason(event.target.value)} maxLength={2000} required disabled={busy} rows={2} />
    </FilterField>
    {error && <p className="period-error" role="alert">{error}</p>}
    <button className="btn btn-primary" disabled={busy || !reason.trim() || (move && (!date || sameMonth))}>
      {busy ? "Posting..." : move ? "Post on new date" : "Approve original date"}
    </button>
  </form>;
}

function ReviewJournalPreview({ journals }: { journals: ReviewJournal[] }) {
  const entries = journals.filter(journal => journal.status !== "rejected").sort((a, b) => a.entry_number - b.entry_number);
  const { params, update } = useDrawerUrl();
  const entry = Number(params.get("reviewEntry"));
  const active = entries.find(journal => journal.entry_number === entry)?.entry_number ?? entries[0]?.entry_number;
  const setActive = (reviewEntry: number) => update({ reviewEntry }, true);
  const query = useReportQuery<JournalEntry>(active ? `/api/reports/journal-entry?entry=${active}` : null);
  return <section className="period-review-entry" aria-label="Saved journal entries">
    {entries.length > 1 && <div className="period-review-journals" role="group" aria-label="Select a journal">
      {entries.map(entry => <button key={entry.id} type="button" className="btn btn-quiet" aria-pressed={active === entry.entry_number}
        onClick={() => setActive(entry.entry_number)}>{formatJournalNumber(entry.entry_number)}</button>)}
    </div>}
    {active && (query.pending ? <p className="drill-state" role="status">Loading journal lines...</p> : query.error || !query.data
      ? <p className="drill-state" role="alert">Journal entry could not be loaded. <button type="button" className="btn btn-quiet" onClick={query.retry}>Try again</button></p>
      : <JournalEntryDetails entry={query.data} />)}
    {journals.filter(journal => journal.status === "rejected").map(journal => <p className="drill-state" key={journal.id}>Entry {formatJournalNumber(journal.entry_number)} was rejected.</p>)}
  </section>;
}

function airtableSourceUrl({ source_table, source_record_id }: Pick<Review, "source_table" | "source_record_id">) {
  if (!/^tbl[a-zA-Z0-9]{14}$/.test(source_table) || !/^rec[a-zA-Z0-9]{14}$/.test(source_record_id)) return null;
  const base = source_table === "tblWJa1fBZ5N3Gr2R" || source_table === "tbluu8xLl2sH5K6Bl" ? "appHRH3XsxSDnNc6u"
    : source_table === "tblwb6hTGQddUcwv3" ? "appUmNWk9Fry1AB5g" : "app0Q1UMEdUeWl538";
  return `https://airtable.com/${base}/${source_table}/${source_record_id}`;
}

function renderAirtableSource(source: Pick<Review, "source_table" | "source_record_id">) {
  const href = airtableSourceUrl(source);
  return href ? <a href={href} target="_blank" rel="noreferrer">{source.source_record_id}</a> : source.source_record_id;
}

export function PeriodManagement() {
  const { params, update } = useDrawerUrl();
  const today = todayChicago(), initial = initialPeriod(params, today);
  const [range, setRange] = useState<PeriodRange>(initial.range);
  const [grouping, setGrouping] = useState<PeriodGrouping>("month");
  const [month, setMonth] = useState(initial.month),
    [periodTab, setPeriodTab] = useState<Exclude<PeriodTab, "amount-adjustments">>(params.has("review") ? "pending" : "posted"),
    [page, setPage] = useState(1),
    [reviewFilter, setReviewFilter] = useState("pending"),
    [version, reload] = useState(0);
  const [data, setData] = useState<Data | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [overview, setOverview] = useState<Pick<Data, "periods" | "canManage"> | null>(null);
  const [reason, setReason] = useState(""),
    [defer, setDefer] = useState(false),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const [details, setDetails] = useState<ReviewDetails | null>(null),
    [detailError, setDetailError] = useState("");
  const tab = params.get("tab") === "amount-adjustments" ? "amount-adjustments" : periodTab;
  const journal = ledgerEntryParam(params.get("entry") ?? undefined) ?? null;
  const selected = requestParam(params.get("review"));
  const review = details && details.item.id === selected ? details.item : null;
  const singleReviewJournal = review?.journals?.length === 1 ? review.journals[0] : null;
  const actionType = params.get("periodAction"), actionMonth = periodMonthParam(params.get("actionMonth"));
  const requestId = requestParam(params.get("actionRequest"));
  const repairLinks = params.get("repairLinks") === "1";
  const action: Action | null = overview?.canManage && actionMonth && (
    actionType === "open" || actionType === "close" || (requestId && (actionType === "approve" || actionType === "reject"))
  ) ? { action: actionType, month: actionMonth, requestId, repairLinks, label: repairLinks ? "Repair Airtable links"
    : actionType === "open" ? "Reopen period" : actionType === "close" ? "Close period" : actionType === "approve" ? "Approve posting" : "Reject posting" } : null;
  const clearAction = { reviewEntry: null, periodAction: null, actionMonth: null, actionRequest: null, repairLinks: null };
  const setAction = (value: Action | null) => value
    ? update({ entry: null, line: null, review: null, periodMonth: month, periodAction: value.action, actionMonth: value.month ?? month, actionRequest: value.requestId, repairLinks: value.repairLinks ? 1 : null })
    : update({ ...clearAction, periodMonth: null }, true);
  const setJournal = (entry: number | null, line?: string) => update({ ...clearAction, entry, line: line ?? null, review: null, periodMonth: entry ? month : null }, !entry);
  const setSelected = (review: string | null) => {
    if (review || params.has("review")) update({ ...clearAction, entry: null, review, periodMonth: review ? month : null }, !review);
  };
  useEffect(() => { setReason(""); setDefer(false); }, [actionType, actionMonth, requestId, selected]);
  const refreshReports = useReportRefresh();
  const read = useReportRead();
  const revision = useReportRevision();
  const selectedMonthButton = useRef<HTMLButtonElement>(null);
  const groups = useMemo(() => periodGroups(range, grouping, overview?.periods), [range, grouping, overview?.periods]);
  const group = groups.find(item => item.months.includes(month)) ?? groups[0];
  useEffect(() => { selectedMonthButton.current?.scrollIntoView({block:"nearest"}); }, [group.key]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    read<Data>(periodDataRequest(group, range, tab, page, reviewFilter))
      .then((body) => {
        if (!controller.signal.aborted) { setData(body); setOverview({periods: body.periods, canManage: body.canManage}); }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [group.from, group.to, range.from, range.to, tab, page, reviewFilter, version, revision, read]);
  useEffect(() => {
    setDetails(null);
    setDetailError("");
    if (!selected) return;
    const controller = new AbortController();
    read<ReviewDetails>(`/api/periods?${new URLSearchParams({ month, requestId: selected })}`)
      .then((body) => {
        if (!controller.signal.aborted) setDetails(body);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setDetailError(e.message);
      });
    return () => controller.abort();
  }, [selected, month, version, revision, read]);
  const period = overview?.periods.find((p) => p.period_month === month);
  const monthly = grouping === "month";
  const changeRange = (value: PeriodRange) => {
    try {
      const next = periodRange(value.from, value.to);
      if (next.from === range.from && next.to === range.to) return;
      setRange(next);
      changeMonth(month >= next.from && month <= next.to ? month : next.to.slice(0, 7) + "-01");
      setData(null); setLoading(true); setSelected(null); setNotice("");
      setError("");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Choose a valid date range."); }
  };
  const changeGrouping = (value: string) => {
    if (value === grouping) return;
    setGrouping(value as PeriodGrouping); setPage(1); setSelected(null); setData(null); setLoading(true);
  };
  const changeTab = (value: PeriodTab) => {
    if (value === tab) return;
    if (value !== "amount-adjustments") setPeriodTab(value);
    if (value === "amount-adjustments" || tab === "amount-adjustments")
      update({ ...clearAction, entry: null, line: null, review: null, periodMonth: null, tab: value === "amount-adjustments" ? value : null }, true);
    else setSelected(null);
    setPage(1); setData(null); setLoading(true);
  };
  const begin = (value: Action) => {
    setReason("");
    setDefer(false);
    setError("");
    setAction(value);
  };
  const changeMonth = (value: string) => {
    if (value === month) return;
    setMonth(value);
    setPage(1);
    setSelected(null);
    setData(null);
    setLoading(true);
    setNotice("");
  };
  const submit = async (decision: Action, reviewReason: string) => {
    setBusy(true);
    setError("");
    try {
      const client = createClient();
      const { data: result, error: failure } = await client.functions.invoke(
        "ledger-periods",
        { body: { ...decision, month: decision.month ?? month, reason: reviewReason, deferPending: defer } },
      );
      if (failure) {
        const body =
          failure.context instanceof Response
            ? await failure.context.json()
            : null;
        throw Error(body?.error || "The action could not be completed.");
      }
      setNotice(
        result.message ||
          (decision.repairLinks ? "Airtable links repaired."
            : decision.action === "approve"
            ? result.postingDate ? `Journal posted on ${formatDate(result.postingDate)}.` : "Journal posted."
            : decision.action === "reject"
              ? "Request rejected. No journals were posted."
              : decision.action === "close"
                ? "Period closed."
                : "Period opened. Pending requests still require approval."),
      );
      update({ ...clearAction, entry: null, line: null, review: null, periodMonth: null }, true);
      reload((n) => n + 1);
      refreshReports();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "The action could not be completed.",
      );
    } finally {
      setBusy(false);
    }
  };
  const last = group.to;
  return (
    <article className="report-page period-page">
      <div className="report-heading">
        <h1 className="report-title">Periods</h1>
      </div>
      <FilterBar label="Period controls">
        <FilterField label="Date range" className="control-bar-period period-range-control">
          <DismissibleMenu className="period-picker" key={`${range.from}:${range.to}`}>
            <summary className="period-picker-trigger"><CalendarMark /><span>{formatDate(range.from)} - {formatDate(range.to)}</span><span aria-hidden="true">▾</span></summary>
            <div className="period-picker-panel ledger-range-panel">
              <div className="date-presets" aria-label="Quick accounting periods">
                {periodPresets(today).map(preset => <button key={preset.label} type="button" className={`preset-link${range.from === preset.range.from && range.to === preset.range.to ? " is-active" : ""}`} onClick={event => { changeRange(preset.range); event.currentTarget.closest("details")?.removeAttribute("open"); }}>{preset.label}</button>)}
              </div>
              <form aria-label="Custom accounting date range" onSubmit={event => {
                event.preventDefault(); const fields = new FormData(event.currentTarget);
                changeRange({from: String(fields.get("from")), to: String(fields.get("to"))});
              }}>
                <div className="ledger-date-fields">
                  <FilterField label="Start date" htmlFor="period-from"><input id="period-from" type="date" name="from" defaultValue={range.from} min="1900-01-01" max="2199-12-31" required /></FilterField>
                  <FilterField label="End date" htmlFor="period-to"><input id="period-to" type="date" name="to" defaultValue={range.to} min="1900-01-01" max="2199-12-31" required /></FilterField>
                </div>
                <button className="btn btn-primary" type="submit">Apply range</button>
              </form>
            </div>
          </DismissibleMenu>
        </FilterField>
        <SearchableSelect label="Group by" value={grouping} options={[{value:"month",label:"Month"},{value:"quarter",label:"Quarter"},{value:"year",label:"Year"}]} onChange={changeGrouping} className="period-grouping" />
        {monthly && overview?.canManage && (
          <button
            className="btn btn-primary period-action"
            disabled={loading}
            onClick={() =>
              begin(
                period?.status === "open"
                  ? { action: "close", label: "Close period" }
                  : {
                      action: "open",
                      label: "Reopen period",
                    },
              )
            }
          >
            {period?.status === "open"
              ? "Close period"
              : "Reopen period"}
          </button>
        )}
      </FilterBar>
      {notice && (
        <p className="period-notice" role="status">
          {notice}
        </p>
      )}
      {error && !action && (
        <div role="alert" className="period-error">
          {error}
          <button
            className="btn btn-quiet"
            onClick={() => reload((n) => n + 1)}
          >
            Retry
          </button>
        </div>
      )}
      <div className="period-workspace">
        <aside className="period-list" aria-label="Accounting periods">
          {groups.map(item => (
            <button key={item.key} ref={group.key === item.key ? selectedMonthButton : undefined}
              className={group.key === item.key ? "is-selected" : ""} aria-current={group.key === item.key ? "date" : undefined}
              onClick={() => changeMonth(item.from)}>
              <span className="period-list-heading"><strong>{item.label}</strong>{item.pending > 0 && <span className="period-pending-count" aria-label={`${item.pending} pending review`}>{item.pending.toLocaleString()}</span>}</span>
              <span className="period-list-summary"><PeriodStatusPill status={item.status} /><span>{item.posted.toLocaleString()} posted</span></span>
            </button>
          ))}
        </aside>
        <section className="period-detail" aria-label="Selected period">
          <div className="period-detail-heading">
            <div className="period-detail-meta">
              <h2>{group.label}</h2>
              <p>
                {monthly ? period?.auto_close_at
                  ? `Posting is open until ${stamp(period.auto_close_at)}.`
                  : period?.closed_at ? `Last closed ${stamp(period.closed_at)} by ${period.closed_by}` : "No close recorded."
                  : `${group.months.length} accounting months - open and close each month separately.`}
              </p>
              {group.adjustments > 0 && (
                <p className="period-warning">
                  Adjusted after close: {group.adjustments}{" "}
                  journals. See History for approvals.
                </p>
              )}
            </div>
            <div className="period-report-links">
              <a
                href={`/income-statement?year=${group.from.slice(0, 4)}&from=${Number(group.from.slice(5, 7))}&to=${Number(group.to.slice(5, 7))}`}
              >
                Income Statement
              </a>
              <a href={`/balance-sheet?asof=${last}`}>Balance Sheet</a>
              <a href={`/general-ledger?from=${group.from}&to=${last}`}>
                General Ledger
              </a>
            </div>
          </div>
          <div
            className="period-tabs"
            role="tablist"
            aria-label="Period records"
          >
            {periodTabs.map((item) => (
              <button
                key={item.id}
                role="tab"
                aria-selected={tab === item.id}
                tabIndex={tab === item.id ? 0 : -1}
                onClick={() => changeTab(item.id)}
                onKeyDown={event => {
                  const count = periodTabs.length, index = periodTabs.findIndex(item => item.id === tab);
                  const next = event.key === "ArrowRight" ? (index + 1) % count : event.key === "ArrowLeft" ? (index + count - 1) % count : event.key === "Home" ? 0 : event.key === "End" ? count - 1 : -1;
                  if (next < 0) return;
                  event.preventDefault(); changeTab(periodTabs[next].id);
                  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("[role=tab]")[next]?.focus();
                }}
              >
                {item.label}
                {item.id === "pending" && group.pending > 0 && <span className="period-pending-count" aria-label={`${group.pending} pending review`}>{group.pending.toLocaleString()}</span>}
              </button>
            ))}
          </div>
          {tab === "pending" && <div className="period-review-filter filter-labels-embedded"><SearchableSelect label="Review status" value={reviewFilter}
            options={[{value:"pending",label:"Pending / repair needed"},{value:"all",label:"All requests"}]}
            onChange={value => {setReviewFilter(value); setPage(1); setData(null); setLoading(true);}} className="period-review-status" /></div>}
          {tab === "amount-adjustments" && <p className="period-review-filter period-adjustment-help">
            This list includes all unresolved amount changes. Review the source and run Sync Ledger after making a correction.
          </p>}
          <div
            className="period-table-wrap"
            role="tabpanel"
            aria-label={periodTabs.find(item => item.id === tab)?.label}
            aria-busy={loading}
          >
            {loading ? (
              <div className="period-loading" role="status">
                <span className="report-spinner" />
                Loading period records...
              </div>
            ) : tab === "amount-adjustments" && !data ? null : !data?.rows.length ? (
              <p className="period-empty">{tab === "amount-adjustments" ? "No amount adjustments need review." : "No records in this period."}</p>
            ) : tab === "posted" ? (
              <LedgerLinesTable rows={data.rows as LedgerRow[]} accounts={data.accounts} entryNumber={journal ?? undefined} onOpenJournal={setJournal} />
            ) : tab === "pending" ? (
              <table className="period-table">
                <thead>
                  <tr>
                    <th>Received (CT)</th>
                    <th>Accounting date</th>
                    <th>Source / category</th>
                    <th>Status</th>
                    <th className="period-actions-heading">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(data.rows as Review[]).map((row) => (
                    <tr key={row.id} className="period-review-row" onClick={event => {
                      if (!(event.target as HTMLElement).closest("button, a")) { setError(""); setSelected(row.id); }
                    }}>
                      <td>{stamp(row.created_at)}</td>
                      <td>{formatDate(row.accounting_date)}
                        {row.approved_entry_date && <small>Posted {formatDate(row.approved_entry_date)}</small>}
                      </td>
                      <td>
                        {row.payload.source?.recordName ||
                          row.payload.paymentName ||
                          row.source_record_id}
                        <small>
                          {row.kind === "reversal"
                            ? "Reversal"
                            : row.payload.categories
                                ?.map((c) => c.ruleCode)
                                .join(", ")}
                        </small>
                        {!!row.journals?.length && <small>{row.journals.map(entry => `Entry #${entry.entry_number}`).join(", ")}</small>}
                      </td>
                      <td>
                        <span className={`period-badge ${row.status}`}>
                          {row.status === "pending"
                            ? "Pending review"
                            : titleCase(row.status)}
                        </span>
                        {row.writeback_pending && (
                          <small>Link writeback pending</small>
                        )}
                      </td>
                      <td>
                        <PeriodReviewActions status={row.status} writebackPending={row.writeback_pending} canManage={data.canManage}
                          onView={() => { setError(""); setSelected(row.id); }} onAllow={() => begin(reviewAction(row))} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : tab === "amount-adjustments" ? (
              <table className="period-table">
                <thead><tr><th>Last checked</th><th>Source</th><th>Rule</th><th>Reason</th></tr></thead>
                <tbody>
                  {(data.rows as AmountReview[]).map(row => (
                    <tr key={`${row.source_table}/${row.source_record_id}/${row.rule_code}`}>
                      <td>{stamp(row.updated_at)}</td>
                      <td>{renderAirtableSource(row)}</td>
                      <td>{row.rule_code}</td>
                      <td>{row.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <table className="period-table">
                <thead>
                  <tr>
                    <th>Time (CT)</th>
                    <th>Action</th>
                    <th>User</th>
                    <th>Reason / details</th>
                  </tr>
                </thead>
                <tbody>
                  {(data.rows as History[]).map((row) => (
                    <tr key={row.id}>
                      <td>{stamp(row.created_at)}</td>
                      <td>{titleCase(row.action)}</td>
                      <td>{row.actor || "Automation"}</td>
                      <td>
                        {row.reason}
                        {row.request_id && (
                          <button
                            className="period-text-button"
                            onClick={() => setSelected(row.request_id)}
                          >
                            View request
                          </button>
                        )}
                        {row.details.journalIds && (
                          <small>
                            Journals: {row.details.journalIds.join(", ")}
                          </small>
                        )}
                        {row.details.accountBalances && (
                          <details>
                            <summary>Closing account balances</summary>
                            <ul>
                              {row.details.accountBalances.map((a) => (
                                <li key={a.account_code}>
                                  {a.account_code}: debit{" "}
                                  {formatReportAmount(Number(a.debit))} / credit{" "}
                                  {formatReportAmount(Number(a.credit))}
                                </li>
                              ))}
                            </ul>
                          </details>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <footer className="period-pagination">
            <span>
              {data?.total
                ? `${(page - 1) * PERIOD_PAGE_SIZE + 1}-${Math.min(page * PERIOD_PAGE_SIZE, data.total)} of ${data.total} ${tab === "posted" ? "lines" : "records"}`
                : "0 records"}
            </span>
            <button
              className="btn btn-quiet"
              disabled={loading || page === 1}
              onClick={() => setPage((n) => n - 1)}
            >
              Previous
            </button>
            <button
              className="btn btn-quiet"
              disabled={loading || page * PERIOD_PAGE_SIZE >= (data?.total ?? 0)}
              onClick={() => setPage((n) => n + 1)}
            >
              Next
            </button>
          </footer>
        </section>
      </div>
      {!action && !selected && journal !== null && (
        <JournalEntryDrawer
          key={journal}
          entryNumber={journal}
          selectedLineId={params.get("line") ?? undefined}
          onClose={() => setJournal(null)}
        />
      )}
      {!action && selected && (
        <JournalDrawer
          title={singleReviewJournal ? `Journal entry ${formatJournalNumber(singleReviewJournal.entry_number, review?.kind === "reversal")}` : "Journal review"}
          closeLabel="Close review" closeDisabled={busy} onClose={() => !busy && setSelected(null)}
        >
          {detailError ? <p className="drill-state" role="alert">{detailError}</p>
            : !review ? <p className="drill-state" role="status">Loading request...</p> : <>
              {overview?.canManage && review.status === "pending" && (
                <ReviewPostingControls key={`controls/${review.id}`} originalDate={review.accounting_date} today={today}
                  busy={busy} error={error} onApprove={(reason, postingDate) => void submit({
                    ...reviewAction(review), postingDate,
                  }, reason)} />
              )}
              {review.last_error && <p className="period-error" role="alert">{review.last_error}</p>}
              {overview?.canManage && canRetryReviewLinks(review.status, review.writeback_pending) && (
                <div className="period-review-retry">
                  <button className="btn btn-primary" onClick={() => begin(reviewAction(review))}>
                    Retry link writeback
                  </button>
                </div>
              )}
              {review.journals?.length ? <ReviewJournalPreview key={review.id} journals={review.journals} />
                : <ReviewPostingRecords key={review.id} review={review} />}
            </>}
        </JournalDrawer>
      )}
      {action && (
        <DetailDrawer
          titleId="period-action-title"
          descriptionId="period-action-month"
          resize={false}
          onClose={() => !busy && setAction(null)}
        >
          <header className="drill-header">
            <div className="drill-heading">
              <h2 id="period-action-title">{action.label}</h2>
            </div>
            <button
              data-drawer-close
              className="drill-icon-button"
              aria-label="Close period action"
              disabled={busy}
              onClick={() => setAction(null)}
            >
              ×
            </button>
          </header>
          <form
            className="period-review-body"
            onSubmit={(e) => {
              e.preventDefault();
              void submit(action, reason);
            }}
          >
            <p id="period-action-month"><strong>{monthLabel(action.month ?? month)}</strong></p>
            <p>
              {action.repairLinks
                ? "Retry updating the source record’s Airtable links for this decision."
                : action.action === "approve"
                ? "Only this reviewed request will be posted. The period status will remain unchanged."
                : action.action === "open"
                  ? "Pending requests will remain pending and require individual approval."
                  : action.action === "close"
                    ? "New postings dated in this period will require review."
                    : "The request will be retained without posting any journals."}
            </p>
            <FilterField label="Reason" htmlFor="period-reason">
              <textarea
                id="period-reason"
                required
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                disabled={busy}
              />
            </FilterField>
            {action.action === "close" && Number(period?.pending_count) > 0 && (
              <label className="period-defer">
                <input
                  type="checkbox"
                  checked={defer}
                  onChange={(e) => setDefer(e.target.checked)}
                  disabled={busy}
                />
                Keep {period?.pending_count} pending requests for separate
                review. This reason documents their deferral.
              </label>
            )}
            {error && (
              <p className="period-error" role="alert">
                {error}
              </p>
            )}
            <button
              className="btn btn-primary"
              disabled={busy || !reason.trim()}
            >
              {busy ? "Saving..." : action.label}
            </button>
          </form>
        </DetailDrawer>
      )}
    </article>
  );
}

const reviewRecordId = (record: ReviewSidebarRecord) => record.id;
function ReviewPostingRecords({ review }: { review: Review }) {
  const periodMonth = review.accounting_date.slice(0, 7) + "-01";
  const list = useSidebarRecords<ReviewSidebarRecord>({
    url: `/api/reports/sidebar?${new URLSearchParams({ kind: "review", requestId: review.id, periodMonth })}`,
    getId: reviewRecordId,
  });
  const sourceName = review.payload.source?.recordName || review.payload.paymentName;
  const sourceUrl = airtableSourceUrl(review);
  return <div className="journal-detail" ref={list.scrollRef}>
    <section className="journal-section" aria-label="General information">
      <h3>General information</h3>
      <JournalFields items={[
        ["Status", <span className={`journal-status ${review.status}`}>{review.status === "pending" ? "Pending review" : titleCase(review.status)}</span>],
        ["Accounting date", <time dateTime={review.accounting_date}>{formatDate(review.accounting_date)}</time>],
      ]} />
    </section>
    <section className="journal-section journal-parties" aria-label="Parties and source">
      <h3>Parties and source</h3>
      <JournalFields items={[["Client", "-"], ["Vendor", "-"], ["Source record", sourceName || "-"],
        ["Source link", sourceUrl ? <JournalSourceAction href={sourceUrl} /> : null]]} />
    </section>
    {!list.pending && !list.error && <JournalLines
      total={list.total}
      totals={{ debit: (list.summary.debit ?? 0) / 100, credit: (list.summary.credit ?? 0) / 100 }}
      lines={list.records.map(record => ({
        id: record.id, account_code: record.accountCode, account: { name: record.accountName },
        debit: record.debit / 100, credit: record.credit / 100,
        notes: record.description, audit_link: null, branch: null,
      }))}
    />}
    {(list.pending || list.error || list.hasMore) && <SidebarRecordsFooter state={list} />}
    <section className="journal-section" aria-label="Posting metadata">
      <h3>Posting metadata</h3>
      <JournalFields items={[
        ["Received", stamp(review.created_at)],
        ["Posted", review.approved_entry_date && formatDate(review.approved_entry_date)],
        ["Reviewed by", review.reviewed_by],
        ["Review reason", review.review_reason],
      ]} />
      <details className="journal-audit">
        <summary>Technical identifiers</summary>
        <JournalFields items={[
          ["Review request ID", review.id],
          ["Source event", review.event_type],
          ["Source table", review.source_table],
          ["Source record ID", review.source_record_id],
        ]} />
      </details>
    </section>
  </div>;
}
