import { getInventoryCommitment, countPostedEntries, getTrialBalances } from "./ledger";
import { ledgerRead } from "./report-session";
import { balanceSheetDates, incomeStatementMonths, previousIncomePeriod } from "./statement-data";
import type { BalanceSheetData, IncomeRange, IncomeStatementData } from "./statement-data";

/** Server-side: one batched trial-balance read plus the posted-entry count per statement data window. */
export async function loadIncomeStatementData({ year, from, to, toYear, branch }: IncomeRange): Promise<IncomeStatementData> {
  const range = { year, from, to, ...(toYear !== undefined ? { toYear } : {}), branch }, months = incomeStatementMonths(range), previous = previousIncomePeriod(range);
  const [balances, posted, salesMilestones] = await Promise.all([
    getTrialBalances([...months, previous].map(period => ({ asOf: period.to, from: period.from })), branch),
    countPostedEntries(months[months.length - 1].to, months[0].from, branch),
    ledgerRead(async client => {
      const { data, error } = await client.rpc("get_mta_sales_months", {
        p_from: months[0].from, p_to: months[months.length - 1].to, p_branch: branch ?? null,
      });
      if (error) throw new Error(`Sales milestone totals failed: ${error.message}`);
      return (data ?? []) as IncomeStatementData["salesMilestones"];
    }),
  ]);
  const incomeBalances = balances.map(accounts => accounts.filter(account => account.account_type === "revenue" || account.account_type === "expense"));
  return { ...range, months: months.map((period, index) => ({ period, accounts: incomeBalances[index] })), previous: incomeBalances[months.length], posted, salesMilestones };
}

export async function loadBalanceSheetData(asOf: string, branch?: string): Promise<BalanceSheetData> {
  const dates = balanceSheetDates(asOf);
  const [balances, posted, commitment] = await Promise.all([
    getTrialBalances(dates.map(date => ({ asOf: date, from: null })), branch),
    countPostedEntries(asOf, null, branch),
    branch ? null : getInventoryCommitment(),
  ]);
  return { asOf, branch, commitment, balances: Object.fromEntries(dates.map((date, index) => [date, balances[index]])), posted };
}
