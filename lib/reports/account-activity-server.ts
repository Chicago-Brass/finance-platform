import { branchParam } from "./branch";
import { ledgerAccountParam } from "@/components/ledger-table-utils";
import { cleanDate } from "@/lib/dates";
import { dayBefore, naturalNet, shiftYears, toActivityLine } from "./account-activity";
import type { AccountActivityFacets, AccountActivityLines, AccountActivitySummary, ActivityFilters, DrillRange } from "./account-activity";
import { getTrialBalances, type LedgerRow } from "./ledger";
import type { JournalPartyDetails } from "./journal-entry";
import { ledgerRead } from "./report-session";
import { cents } from "./report-utils";

export type AccountActivityInput = DrillRange & { account: string };

export function accountActivityInput(input: Record<string, string | undefined>): AccountActivityInput {
  const account = ledgerAccountParam(input.account);
  const from = cleanDate(input.from, ""), to = cleanDate(input.to, "");
  const mode = input.mode === "balance" ? "balance" : input.mode === "period" ? "period" : null;
  const days = from && to ? (Date.parse(to) - Date.parse(from)) / 86_400_000 : -1;
  if (!account || !mode || days < 0 || days > 3700) throw new RangeError("Invalid account drill-down request.");
  return { account, from, to, mode, branch: branchParam(input.branch) };
}

type Cursor = { date: string; entry: number; line: number };

export function accountActivityPageInput(input: Record<string, string | undefined>) {
  const scope = accountActivityInput(input);
  const month = input.month ?? "";
  const offset = input.offset ?? "";
  const side = input.side || "all";
  if ((month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) ||
      (offset && offset !== "split" && offset !== "none" && !ledgerAccountParam(offset)) ||
      (side !== "all" && side !== "debit" && side !== "credit")) {
    throw new RangeError("Invalid account activity filters.");
  }
  let cursor: Cursor | null = null;
  if (input.cursor) {
    const match = /^(\d{4}-\d{2}-\d{2})~([1-9]\d*)~([1-9]\d*)$/.exec(input.cursor);
    const entry = Number(match?.[2]), line = Number(match?.[3]);
    if (!match || !cleanDate(match[1], "") || !Number.isSafeInteger(entry) || !Number.isInteger(line) || line > 2_147_483_647)
      throw new RangeError("Invalid account activity cursor.");
    cursor = { date: match[1], entry, line };
  }
  const filters: ActivityFilters = { query: input.q?.trim().slice(0, 200) ?? "", month, offset, side };
  return { ...scope, filters, cursor };
}

function scopeArgs({ account, from, to, branch }: AccountActivityInput) {
  return { p_account: account, p_from: from, p_to: to, p_branch: branch ?? null };
}

/** Account totals and filter choices describe the full unfiltered date range. */
export async function getAccountActivitySummary(scope: AccountActivityInput): Promise<AccountActivitySummary> {
  const { account, from, to, mode, branch } = scope;
  const previousFrom = shiftYears(from, -1), previousTo = shiftYears(to, -1);
  const [[current, comparison], facets] = await Promise.all([
    getTrialBalances([
      { asOf: to, from },
      mode === "balance" ? { asOf: dayBefore(from), from: null } : { asOf: previousTo, from: previousFrom },
    ], branch),
    ledgerRead(async client => {
      const { data, error } = await client.rpc("get_account_activity_facets", scopeArgs(scope));
      if (error) throw new Error(`Account activity facets failed: ${error.message}`);
      return data as AccountActivityFacets;
    }),
  ]);
  const row = current.find(row => row.account_number === account);
  if (!row) throw new Error("Account is not available in the chart of accounts.");
  const normalBalance = row.normal_balance === "credit" ? "credit" : "debit";
  const other = comparison.find(row => row.account_number === account);
  const otherNet = other ? naturalNet(cents(other.total_debit), cents(other.total_credit), normalBalance) : 0;
  return {
    mode, from, to, facets,
    account: { code: account, name: row.account_name, normalBalance },
    debit: cents(row.total_debit), credit: cents(row.total_credit),
    opening: mode === "balance" ? otherNet : null,
    previous: mode === "period" ? { from: previousFrom, to: previousTo, net: otherNet } : null,
  };
}

/** Fetch only matching posted lines; date, entry and line keep the cursor deterministic. */
export async function getAccountActivityLines(input: ReturnType<typeof accountActivityPageInput>): Promise<AccountActivityLines> {
  const { filters, cursor } = input;
  let { from, to } = input;
  if (filters.month) {
    const monthStart = `${filters.month}-01`;
    const end = new Date(`${monthStart}T00:00:00Z`);
    end.setUTCMonth(end.getUTCMonth() + 1, 0);
    const monthEnd = end.toISOString().slice(0, 10);
    from = from > monthStart ? from : monthStart;
    to = to < monthEnd ? to : monthEnd;
    if (from > to) return { lines: [], nextCursor: null };
  }
  if (cursor && (cursor.date < from || cursor.date > to)) throw new RangeError("Invalid account activity cursor.");
  return ledgerRead(async client => {
    const { data, error } = await client.rpc("get_account_activity_slice", {
      ...scopeArgs({ ...input, from, to }),
      p_query: filters.query, p_offset: filters.offset || null, p_side: filters.side,
      p_cursor_date: cursor?.date ?? null, p_cursor_entry: cursor?.entry ?? null, p_cursor_line: cursor?.line ?? null,
    });
    if (error) throw new Error(`Account activity query failed: ${error.message}`);
    const { rows, hasMore } = data as { rows: (LedgerRow & JournalPartyDetails)[]; hasMore: boolean };
    const last = rows.at(-1);
    return {
      lines: rows.map(row => toActivityLine(row, row)),
      nextCursor: hasMore && last ? `${last.date}~${last.entry_number}~${last.line_no}` : null,
    };
  });
}
