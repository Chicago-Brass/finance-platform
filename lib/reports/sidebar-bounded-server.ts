import { GET as reconciliationRead } from "@/app/api/reports/reconciliation/route";
import { GET as periodRead } from "@/app/api/periods/route";
import { groupReconciliationLines, type CompletedStatement, type Line, type ReconciliationGroup, type Workspace } from "@/lib/reconciliation/model";
import { getJournalEntry, journalEntryNumber, type JournalLine } from "./journal-entry";
import { cents } from "./report-utils";
import { formatJournalNumber } from "@/lib/format";
import { parseSidebarFilters, type SidebarPage } from "./sidebar-records";

import { boundedSidebarPage, checkCents, reviewPage, type ReviewSource, type SearchRecord } from "./sidebar-bounded";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const accountCode = /^\d{3}\.\d{3}$/;
async function readJson<T>(reader: (request: Request) => Promise<Response>, query: URLSearchParams, path: string): Promise<T> {
  const response = await reader(new Request(`https://finance.internal${path}?${query}`));
  if (!response.ok) throw new Error("Sidebar records could not be loaded.");
  return response.json();
}

function reconciliationRecord<T>(record: T, lines: Line[], id: string, account: string): SearchRecord<T> {
  const date = lines[0].payment_date ?? lines[0].entry_date;
  return { record, id, date, accounts: [{ value: account, label: account }],
    text: lines.map(line => [line.description, line.counterparty, line.vendor, line.client, line.vendor_type,
      line.reference_number, line.entry_number, formatJournalNumber(line.entry_number, line.reversal), line.rule_code, line.entry_date, line.payment_date].filter(Boolean).join(" ")).join(" "),
    net: lines.reduce((sum, line) => checkCents(sum + line.amount_cents), 0) };
}

export async function readBoundedSidebar(params: URLSearchParams): Promise<SidebarPage<unknown>> {
  parseSidebarFilters(params);
  const kind = params.get("kind");
  if (kind === "journal") {
    const number = journalEntryNumber(params.get("entry")), entry = await getJournalEntry(number);
    if (!entry) throw new Error("Journal entry is unavailable.");
    const rows: SearchRecord<JournalLine>[] = entry.lines.map(line => ({ record: line, id: String(line.id), date: entry.entry_date,
      accounts: [{ value: line.account_code, label: `${line.account_code} ${line.account?.name ?? ""}`.trim() }],
      debit: cents(line.debit), credit: cents(line.credit),
      text: [number, formatJournalNumber(number, !!entry.reverses_entry_id), entry.entry_date, entry.description, entry.notes, entry.rule_code, entry.source_record_name,
        entry.client_names?.join(" "), entry.vendor_names?.join(" "), entry.reference_number, line.account_code, line.account?.name, line.branch, line.notes].filter(Boolean).join(" ") }));
    return boundedSidebarPage(rows, params);
  }
  if (kind === "statement" || kind === "payment") {
    const account = params.get("account") ?? "";
    if (!accountCode.test(account)) throw new RangeError("Choose a valid account.");
    if (kind === "statement") {
      const statement = params.get("statement") ?? "";
      if (!uuid.test(statement)) throw new RangeError("Choose a valid statement.");
      const activity = params.get("activity") ?? "reconciled";
      if (activity !== "reconciled" && activity !== "outstanding") throw new RangeError("Choose reconciled or outstanding transactions.");
      const { session } = await readJson<{ session: CompletedStatement }>(reconciliationRead,
        new URLSearchParams({ view: "log", account, statement }), "/api/reports/reconciliation");
      const { cleared, outstanding, ...statementSummary } = session;
      const toGroups = (lines: Line[]) => groupReconciliationLines([...lines].sort((a, b) =>
        (b.payment_date ?? b.entry_date).localeCompare(a.payment_date ?? a.entry_date) || b.entry_number - a.entry_number || a.line_id.localeCompare(b.line_id)));
      const reconciledGroups = toGroups(Object.values(cleared));
      const outstandingGroups = toGroups(outstanding ?? []);
      const totals = (groups: ReconciliationGroup[]) => ({
        count: groups.length, amount: groups.reduce((sum, group) => checkCents(sum + group.amount), 0),
      });
      const activityCounts = { reconciled: totals(reconciledGroups), outstanding: totals(outstandingGroups) };
      const groups = activity === "outstanding" ? outstandingGroups : reconciledGroups;
      return {
        ...boundedSidebarPage(groups.map(group => reconciliationRecord(group, group.lines, group.key, account)), params, params.has("after") ? 1000 : 150),
        statement: { ...statementSummary, activityCounts, transactionCount: reconciledGroups.length,
          difference: session.opening_cents + activityCounts.reconciled.amount - session.ending_cents },
      };
    }
    const line = params.get("line") ?? "";
    if (!/^\d{1,19}$/.test(line)) throw new RangeError("Choose a valid payment line.");
    const workspace = await readJson<Workspace>(reconciliationRead,
      new URLSearchParams({ view: "draft", account }), "/api/reports/reconciliation");
    const group = groupReconciliationLines(workspace.lines).find(group => group.lines.some(item => item.line_id === line));
    if (!group) throw new Error("Payment group is unavailable.");
    return boundedSidebarPage(group.lines.map(record => reconciliationRecord(record, [record], record.line_id, account)), params);
  }
  if (kind === "review") {
    const requestId = params.get("requestId") ?? "", month = params.get("periodMonth") ?? "";
    if (!uuid.test(requestId) || !/^\d{4}-(0[1-9]|1[0-2])-01$/.test(month)) throw new RangeError("Choose a valid review request and period.");
    const source = await readJson<ReviewSource>(periodRead, new URLSearchParams({ month, requestId }), "/api/periods");
    return reviewPage(source, params);
  }
  throw new RangeError("Choose a valid sidebar record type.");
}
