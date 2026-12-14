import { GET as reconciliationRead } from "@/app/api/reports/reconciliation/route";
import { GET as periodRead } from "@/app/api/periods/route";
import { groupReconciliationLines, type CompletedStatement, type Line, type ReconciliationGroup, type Workspace } from "@/lib/reconciliation/model";
import { getJournalEntry, journalEntryNumber, type JournalLine } from "./journal-entry";
import { cents } from "./report-utils";
import { formatJournalNumber } from "@/lib/format";
import { parseSidebarFilters, type SidebarPage } from "./sidebar-records";

type Choice = { value: string; label: string };
type SearchRecord<T> = { record: T; id: string; date: string; text: string; accounts: Choice[]; debit?: number; credit?: number; net?: number };
export type ReviewSidebarRecord = {
  id: string; rule: string; description: string; accountCode: string; accountName: string;
  debit: number; credit: number; entryId?: string;
};
type ReviewSource = {
  item: { kind: string; accounting_date: string; journals?: unknown[]; payload: { categories?: {
    ruleCode: string; entryKey?: string; transactionType: string;
    postings: { debitAccount: { number?: string; recordId?: string }; creditAccount: { number?: string; recordId?: string }; amount: string }[];
  }[] } };
  accounts: { code: string; name: string; airtable_record_id: string | null }[];
  lines: { entry_id: string; line_no: number; account_code: string; debit: number | string; credit: number | string }[];
};
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const accountCode = /^\d{3}\.\d{3}$/;
const checkCents = (value: number) => { if (!Number.isSafeInteger(value)) throw new Error("Record amount is outside the supported range."); return value; };

/** Filter the entire authoritative object before paging, including saved and unposted records. */
export function boundedSidebarPage<T>(rows: SearchRecord<T>[], params: URLSearchParams): SidebarPage<T> {
  const filters = parseSidebarFilters(params), query = filters.query.toLocaleLowerCase();
  const months = [...new Set(rows.map(row => row.date.slice(0, 7)))].sort().reverse().map(value => ({ value,
    label: new Date(`${value}-01T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }) }));
  const accounts = [...new Map(rows.flatMap(row => row.accounts).map(option => [option.value, option])).values()].sort((a, b) => a.value.localeCompare(b.value));
  const matched = rows.filter(row => (!query || row.text.toLocaleLowerCase().includes(query))
    && (!filters.month || row.date.slice(0, 7) === filters.month)
    && (!filters.account || row.accounts.some(account => account.value === filters.account))
    && (filters.side !== "debit" || !!row.debit) && (filters.side !== "credit" || !!row.credit));
  const after = params.get("after");
  if (after && after.length > 200) throw new RangeError("Choose a valid record cursor.");
  const position = after ? matched.findIndex(row => row.id === after) : -1;
  if (after && position < 0) throw new RangeError("Records changed. Reload the sidebar.");
  const page = matched.slice(position + 1, position + 1001);
  const summary: SidebarPage<T>["summary"] = {};
  for (const field of ["debit", "credit", "net"] as const) {
    if (rows.some(row => row[field] !== undefined)) summary[field] = matched.reduce((sum, row) => checkCents(sum + (row[field] ?? 0)), 0);
  }
  return { records: page.map(row => row.record), total: matched.length,
    next: position + 1 + page.length < matched.length ? page[page.length - 1].id : null,
    summary, options: { months, accounts } };
}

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
        ...boundedSidebarPage(groups.map(group => reconciliationRecord(group, group.lines, group.key, account)), params),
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
    const records: ReviewSidebarRecord[] = [];
    if (!source.item.journals?.length) {
      for (const [i, category] of (source.item.payload.categories ?? []).entries()) {
        for (const [j, posting] of category.postings.entries()) {
          const amount = cents(posting.amount);
          for (const side of ["debit", "credit"] as const) {
            const reference = side === "debit" ? posting.debitAccount : posting.creditAccount;
            const code = reference.number === "0747" ? "112.300" : reference.number;
            const account = source.accounts.find(account => reference.recordId && account.airtable_record_id === reference.recordId || account.code === code);
            records.push({ id: `posting/${i}/${j}/${side}`, rule: category.ruleCode,
              description: [category.entryKey, category.transactionType].filter(Boolean).join(" / "),
              accountCode: account?.code ?? code ?? "", accountName: account?.name ?? reference.recordId ?? "Unresolved account",
              debit: side === "debit" ? amount : 0, credit: side === "credit" ? amount : 0 });
          }
        }
      }
      if (source.item.kind === "reversal") for (const line of source.lines) {
        const account = source.accounts.find(account => account.code === line.account_code);
        records.push({ id: `reversal/${line.entry_id}/${line.line_no}`, rule: "Reversal", description: "Proposed reversal",
          entryId: line.entry_id, accountCode: line.account_code, accountName: account?.name ?? "", debit: cents(line.credit), credit: cents(line.debit) });
      }
    }
    return boundedSidebarPage(records.map(record => ({ record, id: record.id, date: source.item.accounting_date,
      debit: record.debit, credit: record.credit, accounts: [{ value: record.accountCode, label: `${record.accountCode} ${record.accountName}`.trim() }],
      text: [record.rule, record.description, record.accountCode, record.accountName, record.entryId, source.item.accounting_date].filter(Boolean).join(" ") })), params);
  }
  throw new RangeError("Choose a valid sidebar record type.");
}
