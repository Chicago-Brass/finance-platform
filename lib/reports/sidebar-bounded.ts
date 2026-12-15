import { cents } from "./report-utils";
import { parseSidebarFilters, type SidebarPage } from "./sidebar-records";

type Choice = { value: string; label: string };
export type SearchRecord<T> = { record: T; id: string; date: string; text: string; accounts: Choice[]; debit?: number; credit?: number; net?: number };
export type ReviewSidebarRecord = {
  id: string; rule: string; description: string; accountCode: string; accountName: string;
  debit: number; credit: number; entryId?: string;
};
export type ReviewSource = {
  item: { kind: string; accounting_date: string; journals?: unknown[]; payload: { categories?: {
    ruleCode: string; entryKey?: string; transactionType: string;
    postings: { debitAccount: { number?: string; recordId?: string }; creditAccount: { number?: string; recordId?: string }; amount: string }[];
  }[] } };
  accounts: { code: string; name: string; airtable_record_id: string | null }[];
  lines: { entry_id: string; line_no: number; account_code: string; debit: number | string; credit: number | string }[];
};
export const checkCents = (value: number) => { if (!Number.isSafeInteger(value)) throw new Error("Record amount is outside the supported range."); return value; };

/** Filter the entire authoritative object before paging, including saved and unposted records. */
export function boundedSidebarPage<T>(rows: SearchRecord<T>[], params: URLSearchParams, limit = 1000): SidebarPage<T> {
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
  const page = matched.slice(position + 1, position + 1 + limit);
  const summary: SidebarPage<T>["summary"] = {};
  for (const field of ["debit", "credit", "net"] as const) {
    if (rows.some(row => row[field] !== undefined)) summary[field] = matched.reduce((sum, row) => checkCents(sum + (row[field] ?? 0)), 0);
  }
  return { records: page.map(row => row.record), total: matched.length,
    next: position + 1 + page.length < matched.length ? page[page.length - 1].id : null,
    summary, options: { months, accounts } };
}

export function reviewPage(source: ReviewSource, params = new URLSearchParams()): SidebarPage<ReviewSidebarRecord> {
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
