"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";
import { formatReportAmount } from "@/lib/format";
import { formatDate } from "@/lib/reports/report-utils";
import { createClient } from "@/lib/supabase/client";
import { AIRTABLE_CONVERTED, DISCREPANCY_PAGE_SIZE } from "@/lib/maintenance/discrepancy";
import type { DiscrepancyPeriod, DiscrepancyReason, DiscrepancyRecord, DiscrepancyRecordPage, DiscrepancySection, DiscrepancySnapshot, WorkbookReference } from "@/lib/maintenance/discrepancy";
import { Button } from "./Button";
import { DetailDrawer, DrawerHeader } from "./DetailDrawer";
import { SegmentedControl } from "./FilterControls";
import { useReportQuery, useReportRead } from "./ReportData";
import { ReportIcon } from "./ReportIcons";
import { SidebarTable } from "./SidebarTable";
import { journalLedgerHref, safeAuditLink } from "./ledger-table-utils";
import { useDrawerUrl } from "./useDrawerUrl";
import "./discrepancy-report.css";

type Report = "converted" | "ledger" | "old-vercel";
const api = "/api/maintenance/discrepancy";
const money = (cents: number | null) => formatReportAmount(cents === null ? null : cents / 100);
const number = (count: number) => count.toLocaleString("en-US");
const periods = [{ value: "ytd", label: "Year to date" }, { value: "all", label: "All time" }] as const;
const airtableRecord = (table: string, id: string) => `https://airtable.com/app0Q1UMEdUeWl538/${table}/${id}`;

type SectionStatus = "fully-resolved" | "partially-resolved";

function sectionStatus(section: DiscrepancySection): SectionStatus | undefined {
  const { reasons } = section;
  if (!reasons.length) {
    return section.reviewed && section.differenceCents === 0 ? "fully-resolved" : undefined;
  }
  if (reasons.some(reason => !reason.resolved && !reason.pending)) return;
  return reasons.every(reason => reason.resolved || reason.pending === "verification")
    ? "fully-resolved"
    : "partially-resolved";
}

function reasonOrder(reason: DiscrepancyReason) {
  if (reason.resolved) return reason.pending ? 2 : 3;
  return reason.pending ? 1 : 0;
}

export function DiscrepancyReport() {
  const { params, update } = useDrawerUrl();
  const tab = params.get("tab");
  const report: Report = tab === "old-vercel" || tab === "ledger" ? tab : "converted";
  const audit = report === "old-vercel";
  const ledger = report !== "converted";
  const overviewScroll = useRef<HTMLDivElement>(null);
  const read = useReportRead();
  const parents = useRef(new Map<string, string>());
  const period: DiscrepancyPeriod = !ledger && params.get("period") === "all" ? "all" : "ytd";
  const title = audit ? "AT Old vs Vercel" : ledger ? "Ledger Discrepancy Report" : "Airtable Discrepancy Report";
  const leftLabel = audit ? "AT Old" : ledger ? "Airtable NEW" : "Old";
  const rightLabel = audit ? "Vercel Delivered" : ledger ? "Ledger" : "New";
  const snapshot = useReportQuery<DiscrepancySnapshot>(ledger ? `${api}?report=${report}` : api);
  const sections = snapshot.data?.periods[period];
  const section = sections?.find(row => row.id === params.get("section"));
  const reasons = section ? (
    ledger ? [...section.reasons].sort((a, b) => reasonOrder(a) - reasonOrder(b))
      : section.reasons.filter(row => !row.resolved)
  ) : [];
  const reason = reasons.find(row => row.id === params.get("reason") && row.count > 0);

  useEffect(() => {
    const url = new URL(window.location.href);
    const legacy = /^#discrepancy-([a-z0-9-]+)$/.exec(url.hash);
    let changed = false;
    if (ledger && url.searchParams.has("period")) {
      url.searchParams.delete("period");
      changed = true;
    }
    if (legacy && !url.searchParams.has("section")) {
      url.hash = "";
      url.searchParams.set("section", legacy[1]);
      changed = true;
    }
    if (changed) window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }, [ledger, params]);

  useLayoutEffect(() => {
    overviewScroll.current?.scrollTo(0, 0);
  }, [report, period]);

  function switchReport(event: MouseEvent<HTMLAnchorElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const url = new URL(event.currentTarget.href);
    if (url.href !== window.location.href) window.history.pushState(null, "", url.pathname + url.search);
  }

  function warmReason(reason: DiscrepancyReason) {
    if (section && snapshot.data && reason.count) {
      void read(recordRequest(report, period, snapshot.data.version, section.id, reason.id, 1)).catch(() => {});
    }
  }

  function open(sectionId: string, reasonId: string | null) {
    const parent = window.location.href;
    update({ section: sectionId, reason: reasonId, recordPage: null });
    parents.current.set(window.location.href, parent);
  }

  function close(closeSection: boolean) {
    const url = new URL(window.location.href);
    url.searchParams.delete("reason");
    url.searchParams.delete("recordPage");
    if (closeSection) url.searchParams.delete("section");
    if (parents.current.get(window.location.href) === url.href) window.history.back();
    else update({ section: closeSection ? null : section?.id, reason: null, recordPage: null }, true);
  }

  const pageParam = Number(params.get("recordPage")) || 1;
  const page = reason ? Math.min(Math.max(1, Math.floor(pageParam)), Math.ceil(reason.count / DISCREPANCY_PAGE_SIZE)) : 1;
  const changePage = (value: number) => {
    const parent = parents.current.get(window.location.href);
    update({ recordPage: value === 1 ? null : value }, true);
    if (parent) parents.current.set(window.location.href, parent);
  };

  const periodQuery = period === "all" ? "?period=all" : "";
  return <section className="discrepancy-workspace">
    <nav className="discrepancy-tabs" aria-label="Discrepancy reports">
      <a href={`/discrepancy-reports${periodQuery}`} onClick={switchReport} aria-current={ledger ? undefined : "page"}>Airtable Discrepancy Report</a>
      <a href="/discrepancy-reports?tab=ledger" onClick={switchReport} aria-current={report === "ledger" ? "page" : undefined}>Ledger Discrepancy Report</a>
      <a href="/discrepancy-reports?tab=old-vercel" onClick={switchReport} aria-current={audit ? "page" : undefined}>AT Old vs Vercel</a>
    </nav>
    <div className="discrepancy-scroll" ref={overviewScroll} data-report={ledger ? "ledger" : "airtable"}>
      <div className="discrepancy-intro">
        <div>
          <h1>{title}</h1>
          <p>{audit ? "Reviewed workbook amounts. Difference = AT Old minus Vercel Delivered. Select an account, then an issue to review records and leave a comment." : ledger ? "Compare year-to-date amounts from the NEW Airtable Converted charts with the mapped Finance Income Statement accounts." : "Compare the OLD and NEW charts on Airtable’s Converted income statement."}</p>
        </div>
        <a href={ledger ? "/income-statement" : AIRTABLE_CONVERTED} target="_blank" rel="noreferrer">
          {ledger ? "Open Income Statement" : "Open Airtable report"} <ReportIcon name="externalLink" />
        </a>
      </div>
      <div className="discrepancy-controls">
        {!ledger && <SegmentedControl label="Comparison period" options={periods} value={period}
          onChange={value => update({ period: value === "all" ? "all" : null, section: null, reason: null, recordPage: null })} />}
        {snapshot.data && ledger && <strong>{audit ? "Workbook review" : "Year to date"}</strong>}
        {snapshot.data && <span>{period === "ytd" ? `${snapshot.data.year} · ` : ""}Snapshot {formatDate(snapshot.data.asOf)}</span>}
      </div>
      {snapshot.pending && <p className="discrepancy-state" role="status">Loading comparison…</p>}
      {snapshot.error && <p className="discrepancy-state" role="alert">The comparison could not be loaded. <Button onClick={snapshot.retry}>Retry</Button></p>}
      {sections && <div className="discrepancy-overview">
        <table className="discrepancy-table">
          <thead><tr><th scope="col">Section</th>{ledger && <th scope="col" className="discrepancy-ledger-account">{audit ? "Period" : "Ledger account"}</th>}<th scope="col">{leftLabel}</th><th scope="col">{rightLabel}</th><th scope="col">Difference</th></tr></thead>
          <tbody>{sections.map(row => {
            const status = ledger ? sectionStatus(row) : undefined;
            return <tr key={row.id} className={status === "fully-resolved" ? "discrepancy-selectable discrepancy-row-resolved" : "discrepancy-selectable"}
              onClick={event => { if (!(event.target as HTMLElement).closest("button")) open(row.id, null); }}>
              <th scope="row"><div className="discrepancy-section-cell">
                <button className="discrepancy-row-button" type="button" title={row.title} onClick={() => open(row.id, null)}>
                  {row.title}</button>
                <ReasonStatusPill status={status} />
              </div></th>
              {ledger && <td className="discrepancy-ledger-account" title={row.mapping || "Unmapped"}>{row.mapping || "Unmapped"}</td>}
              <td>{money(row.oldCents)}</td><td>{money(row.newCents)}</td><td className="discrepancy-difference" data-matches={row.differenceCents === 0}>{money(row.differenceCents)}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
    </div>
    {section && (reason && snapshot.data
      ? <RecordDrawer key={`${period}/${section.id}/${reason.id}`} section={section} reason={reason}
          period={period} version={snapshot.data.version} report={report} page={page} onPage={changePage} onClose={() => close(false)} />
      : <SectionDrawer key={section.id} section={section} reasons={reasons} ledger={ledger} leftLabel={leftLabel} rightLabel={rightLabel}
          onSelect={row => { warmReason(row); open(section.id, row.id); }} onIntent={warmReason} onClose={() => close(true)} />)}
  </section>;
}

function ReasonStatusPill({ status }: { status?: SectionStatus | "resolved" | DiscrepancyReason["pending"] }) {
  if (!status) return null;
  return <span className={`discrepancy-pill discrepancy-pill-${status}`}>
    {{
      "fully-resolved": "Fully resolved",
      "partially-resolved": "Partially resolved",
      resolved: "Resolved",
      shipment: "Awaiting shipment",
      decision: "Pending decision",
      ram: "Waiting For Ram To Resolve",
      verification: "Resolved · Pending verification",
    }[status]}
  </span>;
}

function FreightBarChart({ title, bars }: { title: string; bars: { label: string; cents: number; count?: number }[] }) {
  const maximum = Math.max(...bars.map(bar => bar.cents));
  return <figure className="discrepancy-freight-chart">
    <figcaption>{title}</figcaption>
    <dl>
      {bars.map((bar, index) => <div className="discrepancy-freight-chart-row" key={bar.label}>
        <dt>{bar.label}{bar.count !== undefined && <small>{number(bar.count)} {bar.count === 1 ? "record" : "records"}</small>}</dt>
        <dd className="discrepancy-freight-chart-track" aria-hidden="true">
          <span style={{ width: `${maximum ? bar.cents / maximum * 100 : 0}%` }} data-series={index % 2} />
        </dd>
        <dd className="discrepancy-freight-chart-value">{money(bar.cents)}</dd>
      </div>)}
    </dl>
  </figure>;
}

function OmittedFreightChart({ records, reason }: { records: DiscrepancyRecord[]; reason: DiscrepancyReason }) {
  if (!records.length || records.length !== reason.count || records.some(record =>
    record.side !== "Ledger" || !record.date || record.cents < 0
  )) return null;
  const months = new Map<string, { cents: number; count: number }>();
  for (const record of records) {
    const month = record.date!.slice(0, 7);
    const existing = months.get(month) ?? { cents: 0, count: 0 };
    existing.cents += record.cents;
    existing.count++;
    months.set(month, existing);
  }
  const label = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
  const bars = [...months.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([month, totals]) => ({
    label: label.format(new Date(`${month}-01T00:00:00Z`)), ...totals,
  }));
  return <FreightBarChart title="Billed freight missing from Airtable by invoice month" bars={bars} />;
}

function SectionDrawer({ section, reasons, ledger, leftLabel, rightLabel, onSelect, onIntent, onClose }: {
  section: DiscrepancySection; reasons: DiscrepancyReason[]; ledger: boolean; leftLabel: string; rightLabel: string;
  onSelect: (reason: DiscrepancyReason) => void; onIntent: (reason: DiscrepancyReason) => void; onClose: () => void;
}) {
  const balances = [
    { label: leftLabel, value: section.oldCents },
    { label: rightLabel, value: section.newCents },
    { label: "Difference", value: section.differenceCents },
  ];
  return <DetailDrawer className="discrepancy-drawer" titleId="discrepancy-section" descriptionId={section.note ? "discrepancy-section-description" : undefined} onClose={onClose}>
    <DrawerHeader titleId="discrepancy-section" title={section.title} closeLabel="Close section" onClose={onClose} />
    <div className="discrepancy-drawer-body">
      <dl className="discrepancy-balances">
        {balances.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{money(value)}</dd></div>)}
      </dl>
      {section.mapping && <p className="discrepancy-mapping">{section.mapping}</p>}
      {section.note && <p id="discrepancy-section-description">{section.note}</p>}
      {ledger && section.id === "freight-in" && section.oldCents !== null && section.newCents !== null &&
        section.oldCents >= 0 && section.newCents >= 0 &&
        <FreightBarChart title="Freight In year to date" bars={[
          { label: leftLabel, cents: section.oldCents }, { label: rightLabel, cents: section.newCents },
        ]} />}
      <div className="discrepancy-drawer-table">
        {reasons.length ? <table className="discrepancy-table">
          <thead><tr><th scope="col">Reason</th><th scope="col">Records</th><th scope="col">Amount</th></tr></thead>
          <tbody>{reasons.map(reason => <tr key={reason.id} className={[reason.count && "discrepancy-selectable", ledger && reason.resolved && !reason.pending && "discrepancy-row-resolved"].filter(Boolean).join(" ")}
            onClick={reason.count ? event => { if (!(event.target as HTMLElement).closest("button")) onSelect(reason); } : undefined}>
            <th scope="row">{reason.count ? <button type="button" className="discrepancy-row-button" onFocus={() => onIntent(reason)} onClick={() => onSelect(reason)}>
              {reason.label}</button> : reason.label}{ledger && <ReasonStatusPill status={reason.pending ?? (reason.resolved ? "resolved" : undefined)} />}
              <span className="discrepancy-reason-description">{reason.description}</span></th>
            <td>{reason.count ? number(reason.count) : "-"}</td><td>{money(reason.cents)}</td>
          </tr>)}</tbody>
        </table> : section.differenceCents === 0 ? <p>The totals agree.</p> : null}
      </div>
    </div>
  </DetailDrawer>;
}

function AuditLinks({ record, ledger }: { record: DiscrepancyRecord; ledger: boolean }) {
  const direct = safeAuditLink(record.sourceUrl ?? null) ?? (record.table ? airtableRecord(record.table, record.id) : undefined);
  const counterpart = record.counterpart ? airtableRecord(record.counterpart.table, record.counterpart.id) : undefined;
  const counterpartLabel = ledger ? "Open supporting Airtable record" : `Open ${record.side === "OLD" ? "NEW" : "OLD"} counterpart`;
  const journal = record.entry && record.date ? journalLedgerHref(record.entry, record.date) : undefined;
  return <span className="discrepancy-audit-links">
    {direct && <a className="drill-source" title="Open Airtable record" href={direct} target="_blank" rel="noopener noreferrer"
      aria-label={`Open Airtable record for ${record.label}`}><ReportIcon name="externalLink" /></a>}
    {counterpart && <a className="drill-source" href={counterpart} target="_blank" rel="noopener noreferrer"
      title={counterpartLabel}
      aria-label={`${counterpartLabel} for ${record.label}`}><ReportIcon name="externalLink" /></a>}
    {journal && <a href={journal} target="_blank" rel="noopener noreferrer" aria-label={`Open ledger journal ${record.entry}`}>Journal</a>}
    {!direct && !counterpart && !journal && "-"}
  </span>;
}

function recordRequest(report: Report, period: DiscrepancyPeriod, version: string, section: string, reason: string, page: number) {
  return `${api}?${new URLSearchParams({
    ...(report !== "converted" ? { report } : {}), period, version, section, reason, page: String(page),
  })}`;
}

function IssueNote({ report: selected, section, reason }: { report: Report; section: string; reason: string }) {
  // Workbook sections use dedicated old-<account> keys within the ledger note namespace.
  const report = selected === "old-vercel" ? "ledger" : selected;
  const [note, setNote] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState("");
  const saved = useRef("");
  const queue = useRef(Promise.resolve());
  const revision = useRef(0);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const { data, error } = await createClient().from("discrepancy_issue_notes").select("note")
          .eq("report", report).eq("section", section).eq("reason", reason).maybeSingle();
        if (error) throw error;
        if (!active) return;
        saved.current = data?.note ?? "";
        setNote(saved.current);
        setLoaded(true);
      } catch {
        if (active) setStatus("Note could not be loaded. Reopen the issue to retry.");
      }
    }
    void load();
    return () => { active = false; };
  }, [report, section, reason]);

  function save(value: string) {
    const version = ++revision.current;
    queue.current = queue.current.then(async () => {
      if (value === saved.current) {
        if (version === revision.current) setStatus("");
        return;
      }
      if (version === revision.current) setStatus("Saving…");
      try {
        const { error } = await createClient().from("discrepancy_issue_notes")
          .upsert({ report, section, reason, note: value }, { onConflict: "report,section,reason" });
        if (error) throw error;
        saved.current = value;
        if (version === revision.current) setStatus("Saved");
      } catch {
        if (version === revision.current) setStatus("Note could not be saved. Leave the field to retry.");
      }
    });
  }

  return <div className="discrepancy-issue-note">
    <label>{selected === "old-vercel" ? "Comment" : "Note"}<textarea rows={3} maxLength={4000} value={note} disabled={!loaded} placeholder={loaded ? selected === "old-vercel" ? "Add a comment…" : "Add a note…" : "Loading note…"}
      onChange={event => { revision.current++; setNote(event.target.value); setStatus(""); }}
      onBlur={event => save(event.currentTarget.value)} /></label>
    {status && <small role="status">{status}</small>}
  </div>;
}

function RecordDrawer({ section, reason, period, version, report, page, onPage, onClose }: {
  section: DiscrepancySection; reason: DiscrepancyReason; period: DiscrepancyPeriod; version: string;
  report: Report; page: number; onPage: (page: number) => void; onClose: () => void;
}) {
  const ledger = report !== "converted";
  const query = useReportQuery<DiscrepancyRecordPage | { references: WorkbookReference[] }>(recordRequest(report, period, version, section.id, reason.id, page));
  const table = useRef<HTMLDivElement>(null);
  const read = useReportRead();
  const pages = Math.ceil(reason.count / DISCREPANCY_PAGE_SIZE);

  useLayoutEffect(() => {
    table.current?.scrollTo(0, 0);
  }, [page]);

  function warmPage(target: number) {
    if (target < 1 || target > pages) return;
    void read(recordRequest(report, period, version, section.id, reason.id, target)).catch(() => {});
  }

  return <DetailDrawer className="discrepancy-drawer discrepancy-record-drawer" titleId="discrepancy-records" descriptionId="discrepancy-records-description" onClose={onClose}>
    <DrawerHeader titleId="discrepancy-records" title={reason.label}
      eyebrow={<button type="button" className="discrepancy-back" onClick={onClose}>‹ {section.title}</button>}
      closeLabel="Back to section" onClose={onClose} />
    <div className="discrepancy-drawer-body">
      <div className="discrepancy-drawer-summary">
        {ledger && <ReasonStatusPill status={reason.pending ?? (reason.resolved ? "resolved" : undefined)} />}
        <p id="discrepancy-records-description">{reason.description}</p>
        {reason.action && <p className="discrepancy-action" data-state={reason.action.split(" ")[0]}>{reason.action}</p>}
        <IssueNote key={`${ledger}/${section.id}/${reason.id}`} report={report} section={section.id} reason={reason.id} />
        {reason.referenceNote && <p>{reason.referenceNote}</p>}
        <strong>{ledger && reason.resolved && "Original difference "}{money(reason.cents)} · {number(reason.count)} {reason.count === 1 ? "record" : "records"}</strong>
      </div>
      {query.pending && <p className="discrepancy-state" role="status">Loading records…</p>}
      {query.error && <p className="discrepancy-state" role="alert">These records could not be loaded. <Button onClick={query.retry}>Retry</Button></p>}
      {query.data && "records" in query.data && ledger && section.id === "freight-in" && reason.id === "airtable-freight-omitted" &&
        <OmittedFreightChart records={query.data.records} reason={reason} />}
      {query.data && "references" in query.data && <div className="discrepancy-drawer-table" ref={table}>
        <SidebarTable className="discrepancy-reference-table">
          <thead><tr>{reason.columns?.map(label => <th scope="col" key={label}>{label}</th>)}<th scope="col">Audit</th></tr></thead>
          <tbody>{query.data.references.map(({ id, table, values }, index) => <tr key={`${id}-${index}`}>
            {values.map((value, column) => <td key={column} title={value}>{value || "-"}</td>)}
            <td><a href={airtableRecord(table, id)} target="_blank" rel="noopener noreferrer"
              aria-label={`Open Airtable record for ${values[0]}`}>Open <ReportIcon name="externalLink" /></a></td>
          </tr>)}</tbody>
        </SidebarTable>
      </div>}
      {query.data && "records" in query.data && <div className="discrepancy-drawer-table" ref={table}>
        <SidebarTable className="discrepancy-record-table"><thead><tr>
          <th scope="col">Record</th><th scope="col">Transaction #</th><th scope="col">Invoice #</th><th scope="col">Date</th>
          <th scope="col" className="num">{ledger && reason.resolved ? "Original difference" : "Difference"}</th><th scope="col">Audit</th>
        </tr></thead><tbody>{query.data.records.map(record => <tr key={`${record.side}-${record.table}-${record.id}`}>
          <td><span className="discrepancy-record-name" title={`${record.label} · ${record.side} · ${record.kind}`}>
            {record.label}</span></td>
          <td title={record.transactionNumbers?.join(", ")}>{record.transactionNumbers?.join(", ")}</td>
          <td title={record.invoiceNumbers?.join(", ")}>{record.invoiceNumbers?.join(", ")}</td>
          <td>{record.date ? formatDate(record.date) : "-"}</td>
          <td className="num" title={`${record.side} amount ${money(record.sourceCents)}`}>{money(record.cents)}</td>
          <td><AuditLinks record={record} ledger={ledger} /></td>
        </tr>)}</tbody></SidebarTable>
      </div>}
      {pages > 1 && <nav className="discrepancy-pagination" aria-label="Record pages">
        <Button disabled={page === 1} onPointerEnter={() => warmPage(page - 1)} onFocus={() => warmPage(page - 1)} onClick={() => onPage(page - 1)}>Previous</Button>
        <span aria-live="polite">Page {page} of {pages}</span>
        <Button disabled={page === pages} onPointerEnter={() => warmPage(page + 1)} onFocus={() => warmPage(page + 1)} onClick={() => onPage(page + 1)}>Next</Button>
      </nav>}
    </div>
  </DetailDrawer>;
}
