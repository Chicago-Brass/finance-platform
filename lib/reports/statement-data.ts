import { balanceAnalyticsDates, getBalanceAnalytics, getIncomeAnalytics, previousQuarterEnd } from "./analytics";
import { balanceSheetPeriods, getBalanceSheet } from "./balance-sheet";
import type { BalanceSheetOptions } from "./balance-sheet";
import { getIncomeStatement, incomeStatementPeriods } from "./income-statement";
import type { IncomeStatementOptions } from "./income-statement";
import { cents, formatDate, monthEnd, monthStart } from "./report-utils";
import type { AccountBalance, Period, Snapshot } from "./report-utils";
import { convertedByAccount, deliveredByAccount, type SalesMilestone } from "./sales-milestones";

/**
 * Statement data is loaded once per data window: the Income Statement's start and end months, or the
 * Balance Sheet's as-of date. Every View (columns) and Display (summary/detail) choice is built
 * from that data in the browser, so switching them needs no request.
 */

export type IncomeBasis = "Delivered" | "Converted" | "Original";
export type IncomeGrain = IncomeStatementOptions["grain"];
export type BalanceGrain = BalanceSheetOptions["grain"];
export type IncomeRange = Pick<IncomeStatementOptions, "year" | "from" | "to" | "toYear" | "branch">;

export type IncomeStatementData = IncomeRange & { months: Snapshot[]; previous: AccountBalance[]; posted: number;
  salesMilestones?: { month: string; milestone: SalesMilestone; amount: string | number }[] };
export type BalanceSheetData = { branch?: string; asOf: string; balances: Record<string, AccountBalance[]>; commitment?: { asOf: string; cents: number } | null; posted: number };

/** One period per calendar month in the range. Quarters and years are sums of these. */
export function incomeStatementMonths({ year, from, to, toYear }: IncomeRange): Period[] {
  return incomeStatementPeriods({ year, from, to, toYear, grain: "month", summary: false });
}

/** The prior-year comparison: the same months one year earlier, as one period. */
export function previousIncomePeriod({ year, from, to, toYear }: IncomeRange): Period {
  return { key: "p1", label: String(year - 1), from: monthStart(year - 1, from),
    to: monthEnd((toYear ?? year) - 1, to) };
}

const decimal = (value: number) => `${value < 0 ? "-" : ""}${Math.floor(Math.abs(value) / 100)}.${String(Math.abs(value) % 100).padStart(2, "0")}`;

/** Sums monthly activity into each period in integer cents. Months are disjoint, so sums are exact. */
export function combineMonths(months: Snapshot[], periods: Period[]): Snapshot[] {
  const accounts = new Map<string, AccountBalance>();
  for (const month of [...months].reverse()) for (const row of month.accounts) if (!accounts.has(row.account_number)) accounts.set(row.account_number, row);
  return periods.map(period => {
    const inside = months.filter(month => month.period.from >= period.from && month.period.to <= period.to);
    const totals = new Map([...accounts.keys()].map(code => [code, { debit: 0, credit: 0, balance: 0 }]));
    for (const month of inside) for (const row of month.accounts) {
      const total = totals.get(row.account_number)!;
      total.debit += cents(row.total_debit);
      total.credit += cents(row.total_credit);
      total.balance += cents(row.balance);
    }
    return {
      period,
      accounts: [...accounts.values()].map(account => {
        const total = totals.get(account.account_number)!;
        return { ...account, total_debit: decimal(total.debit), total_credit: decimal(total.credit), balance: decimal(total.balance) };
      }),
    };
  });
}

export function supportsDelivered(range: IncomeRange) {
  return range.year === 2026 && (range.toYear ?? range.year) === 2026;
}

// Aggregate before rounding so a full year of fractional MTA prices matches the source.
const money = new Intl.NumberFormat("en-US", { useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2 });
function milestoneAmounts(mapping: Map<string, SalesMilestone>, rows: NonNullable<IncomeStatementData["salesMilestones"]>, periods: Period[]) {
  const amounts = new Map<string, Record<string, number>>();
  for (const [account, key] of mapping) {
    const relevant = rows.filter(row => row.milestone === key);
    const total = (from: string, to: string) => cents(money.format(relevant.reduce((sum, row) =>
      row.month >= from && row.month <= to ? sum + Number(row.amount) : sum, 0)));
    const values = Object.fromEntries(periods.map(p => [p.key, total(p.from, p.to)]));
    if (periods.length > 1) values.total = total(periods[0].from, periods[periods.length - 1].to);
    amounts.set(account, values);
  }
  return amounts;
}

export function buildIncomeStatementView(data: IncomeStatementData, grain: IncomeGrain, summary: boolean, basis: IncomeBasis = "Delivered") {
  const options: IncomeStatementOptions = { year: data.year, from: data.from, to: data.to, ...(data.toYear !== undefined ? { toYear: data.toYear } : {}), branch: data.branch, grain, summary };
  const periods = incomeStatementPeriods(options);
  const mapping = basis === "Converted" ? convertedByAccount : deliveredByAccount;
  const overrides = basis !== "Original" && supportsDelivered(data) && data.salesMilestones
    ? milestoneAmounts(mapping, data.salesMilestones, periods) : undefined;
  const report = getIncomeStatement(options, combineMonths(data.months, periods), data.posted, overrides);
  const analytics = getIncomeAnalytics(report, getIncomeStatement(
    { ...options, year: data.year - 1, ...(data.toYear !== undefined ? { toYear: data.toYear - 1 } : {}), grain: "year" },
    [{ period: previousIncomePeriod(data), accounts: data.previous }], 0,
  ));
  if (overrides) {
    report.basis = basis + " - other accounts at posted amounts";
    analytics.movement.comparisonLabel += " (Original)";
    for (const line of report.lines) {
      if (!line.accountCode || !overrides.has(line.accountCode)) continue;
      line.salesMilestone = mapping.get(line.accountCode);
    }
  }
  return { options, report, analytics };
}

const BALANCE_GRAINS: BalanceGrain[] = ["single", "month", "quarter", "year"];

function balanceDatesFor(options: BalanceSheetOptions) {
  const periods = balanceSheetPeriods(options);
  return {
    periods,
    columnYears: [...new Set(periods.map(period => Number(period.to.slice(0, 4))))],
    previousYearEnd: `${Number(options.asOf.slice(0, 4)) - 1}-12-31`,
    comparisonDate: previousQuarterEnd(options.asOf),
    trendDates: balanceAnalyticsDates(options.asOf, periods),
  };
}

/** Every cumulative balance date any View can show for this as-of date. */
export function balanceSheetDates(asOf: string): string[] {
  const dates = new Set<string>();
  for (const grain of BALANCE_GRAINS) {
    const { periods, columnYears, previousYearEnd, comparisonDate, trendDates } = balanceDatesFor({ asOf, grain, summary: false });
    for (const date of [...periods.map(period => period.to), ...trendDates, ...columnYears.map(year => `${year - 1}-12-31`), previousYearEnd, comparisonDate]) dates.add(date);
  }
  return [...dates].sort();
}

export function buildBalanceSheetView(data: BalanceSheetData, grain: BalanceGrain, summary: boolean) {
  const options: BalanceSheetOptions = { asOf: data.asOf, branch: data.branch, grain, summary };
  const { periods, columnYears, comparisonDate, trendDates } = balanceDatesFor(options);
  const at = (date: string) => {
    const rows = data.balances[date];
    if (!rows) throw new Error(`Missing balances for ${date}.`);
    return rows;
  };
  const snapshots = periods.map(period => ({ period, accounts: at(period.to) }));
  const priorYears = new Map(columnYears.map(year => [year, at(`${year - 1}-12-31`)]));
  const report = getBalanceSheet(options, snapshots, priorYears, data.posted, data.commitment);
  const trend = trendDates.map(date => ({ period: { key: date, label: formatDate(date), from: date, to: date }, accounts: at(date) }));
  return { options, report, analytics: getBalanceAnalytics(report, data.asOf, at(comparisonDate), trend) };
}
