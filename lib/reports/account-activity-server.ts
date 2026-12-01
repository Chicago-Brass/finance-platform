import { branchParam } from "./branch";
import { ledgerAccountParam } from "@/components/ledger-table-utils";
import { cleanDate } from "@/lib/dates";
import { dayBefore, naturalNet, shiftYears, toActivityLine } from "./account-activity";
import type { AccountActivityLines, AccountActivitySummary, DrillRange } from "./account-activity";
import { getAccountLedgerPage, getGeneralLedger, getLedgerPartyDetails, getTrialBalances, type LedgerRow } from "./ledger";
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

/** Read the newest 2,000 lines in up to four 500-line pages. */
export async function getAccountActivityLines({ account, from, to, branch }: AccountActivityInput): Promise<AccountActivityLines> {
  const rows: LedgerRow[] = [];
  let truncated = false;
  for (let page = 1; page <= 4; page++) {
    const result = await getAccountLedgerPage(from, to, page, account, branch);
    rows.push(...result.rows);
    truncated = result.hasNext;
    if (!truncated) break;
  }
  return { lines: await enrichLines(rows), truncated };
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
