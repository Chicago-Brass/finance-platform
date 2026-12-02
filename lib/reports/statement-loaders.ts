import { countPostedEntries, getPendingOpeningBalances, getSalesTaxPaymentLines, getTrialBalances } from "./ledger";
import { SALES_TAX_STATES, type SalesTaxPaid } from "./income-statement";
import { cents } from "./report-utils";
import { balanceSheetDates, incomeStatementMonths, previousIncomePeriod } from "./statement-data";
import type { BalanceSheetData, IncomeRange, IncomeStatementData } from "./statement-data";

/** Server-side: one batched trial-balance read plus the posted-entry count per statement data window. */
export async function loadIncomeStatementData({ year, from, to, branch }: IncomeRange): Promise<IncomeStatementData> {
  const range = { year, from, to, branch }, months = incomeStatementMonths(range), previous = previousIncomePeriod(range);
  const [balances, posted, taxLines] = await Promise.all([
    getTrialBalances([...months, previous].map(period => ({ asOf: period.to, from: period.from })), branch),
    countPostedEntries(months[months.length - 1].to, months[0].from, branch),
    getSalesTaxPaymentLines(months[0].from, months[months.length - 1].to, branch),
  ]);
  const salesTaxPaid: SalesTaxPaid = { byState: {}, unassigned: 0 };
  for (const line of taxLines) {
    const refs = new Set(line.state_ref);
    const state = refs.size === 1 && SALES_TAX_STATES.find(state => refs.has(state.stateRef));
    if (!state) {
      salesTaxPaid.unassigned++;
      continue;
    }
    const amounts = salesTaxPaid.byState[state.code] ??= {};
    const month = line.journal_entries.entry_date.slice(0, 7);
    amounts[month] = (amounts[month] ?? 0) + cents(line.debit) - cents(line.credit);
  }
  const incomeBalances = balances.map(accounts => accounts.filter(account => account.account_type === "revenue" || account.account_type === "expense"));
  return { ...range, months: months.map((period, index) => ({ period, accounts: incomeBalances[index] })), previous: incomeBalances[months.length], posted, salesTaxPaid };
}

export async function loadBalanceSheetData(asOf: string, branch?: string): Promise<BalanceSheetData> {
  const dates = balanceSheetDates(asOf);
  const [balances, posted, pendingOpening] = await Promise.all([
    getTrialBalances(dates.map(date => ({ asOf: date, from: null })), branch),
    countPostedEntries(asOf, null, branch),
    branch ? [] : getPendingOpeningBalances(asOf).catch((error: unknown) => {
      console.warn("Pending opening balances unavailable.", error);
      return [];
    }),
  ]);
  return { asOf, branch, balances: Object.fromEntries(dates.map((date, index) => [date, balances[index]])), posted,
    pendingOpening: Object.fromEntries(pendingOpening.map(line => [line.account_code, cents(line.amount)])) };
}
