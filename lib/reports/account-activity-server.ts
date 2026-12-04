import { branchParam } from "./branch";
import { ledgerAccountParam } from "@/components/ledger-table-utils";
import { cleanDate } from "@/lib/dates";
import { dayBefore, naturalNet, shiftYears, toActivityLine } from "./account-activity";
import { NO_ACTIVITY_FILTERS } from "./account-activity";
import type { AccountActivityLines, AccountActivityPage, AccountActivitySummary, ActivityCursor, ActivityFilters, DrillRange } from "./account-activity";
import { getGeneralLedger, getLedgerPartyDetails, getTrialBalances, type LedgerRow } from "./ledger";
import { cents } from "./report-utils";
import { ledgerRead } from "./report-session";

export type AccountActivityInput = DrillRange & { account: string };

export function accountActivityInput(input: Record<string, string | undefined>): AccountActivityInput {
  const account = ledgerAccountParam(input.account);
  const from = cleanDate(input.from, ""), to = cleanDate(input.to, "");
  const mode = input.mode === "balance" ? "balance" : input.mode === "period" ? "period" : null;
  const days = from && to ? (Date.parse(to) - Date.parse(from)) / 86_400_000 : -1;
  if (!account || !mode || days < 0 || days > 3700) throw new RangeError("Invalid account drill-down request.");
  return { account, from, to, mode, branch: branchParam(input.branch) };
}

/** Only two requested periods, in one round trip, independently of the line list. */
export async function getAccountActivitySummary({ account, from, to, mode, branch }: AccountActivityInput): Promise<AccountActivitySummary> {
  const previousFrom = shiftYears(from, -1), previousTo = shiftYears(to, -1);
  const [current, comparison] = await getTrialBalances([
    { asOf: to, from },
    mode === "balance" ? { asOf: dayBefore(from), from: null } : { asOf: previousTo, from: previousFrom },
  ], branch);
  const row = current.find(row => row.account_number === account);
  if (!row) throw new Error("Account is not available in the chart of accounts.");
  const normalBalance = row.normal_balance === "credit" ? "credit" : "debit";
  const other = comparison.find(row => row.account_number === account);
  const otherNet = other ? naturalNet(cents(other.total_debit), cents(other.total_credit), normalBalance) : 0;
  return {
    mode, from, to,
    account: { code: account, name: row.account_name, normalBalance },
    debit: cents(row.total_debit), credit: cents(row.total_credit),
    opening: mode === "balance" ? otherNet : null,
    previous: mode === "period" ? { from: previousFrom, to: previousTo, net: otherNet } : null,
  };
}

export function accountActivityPageInput(input: Record<string, string | undefined>) {
  const filters: ActivityFilters = { query: input.q?.trim() ?? "", month: input.month ?? "", offset: input.offset ?? "", side: "all" };
  if (filters.query.length > 200 || (filters.month && !cleanDate(`${filters.month}-01`, ""))
    || (filters.offset && !["split", "none"].includes(filters.offset) && !ledgerAccountParam(filters.offset))
    || (input.side && !["all", "debit", "credit"].includes(input.side))) throw new RangeError("Invalid account activity filters.");
  filters.side = input.side === "debit" || input.side === "credit" ? input.side : "all";
  let cursor: ActivityCursor | undefined;
  if (input.afterDate !== undefined || input.afterEntry !== undefined || input.afterLine !== undefined) {
    const date = cleanDate(input.afterDate, ""), entry = Number(input.afterEntry), line = Number(input.afterLine);
    if (!date || !Number.isSafeInteger(entry) || entry < 1 || !Number.isSafeInteger(line) || line < 1 || line > 2147483647) {
      throw new RangeError("Invalid account activity cursor.");
    }
    cursor = { date, entry, line };
  }
  return { filters, cursor };
}

/** One user-scoped read filters every matching line before taking the next 1,000. */
export async function getAccountActivityLines({ account, from, to, branch }: AccountActivityInput,
  { filters = NO_ACTIVITY_FILTERS, cursor }: { filters?: ActivityFilters; cursor?: ActivityCursor } = {}): Promise<AccountActivityPage> {
  return ledgerRead(async client => {
    const { data, error } = await client.rpc("get_account_activity_filtered", {
      p_account: account, p_from: from, p_to: to, p_branch: branch ?? null,
      p_query: filters.query, p_month: filters.month, p_offset: filters.offset, p_side: filters.side,
      p_after_date: cursor?.date ?? null, p_after_entry: cursor?.entry ?? null, p_after_line: cursor?.line ?? null,
    });
    if (error) throw new Error("Account activity query failed.");
    return data as AccountActivityPage;
  });
}


/** Export pages use the General Ledger read, which has no four-page limit. */
export async function getAccountActivityExportPage({ account, from, to, branch }: AccountActivityInput, page: number): Promise<AccountActivityLines> {
  const result = await getGeneralLedger(from, to, page, { account, branch }, 500);
  return { lines: await enrichLines(result.rows), truncated: result.hasNext };
}

async function enrichLines(rows: LedgerRow[]) {
  if (!rows.length) return [];
  const details = await getLedgerPartyDetails(rows.map(row => row.entry_number));
  return rows.map(row => toActivityLine(row, details.get(row.entry_number)));
}
