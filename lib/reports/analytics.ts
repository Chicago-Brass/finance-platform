import type { Report } from "./types";
import { accountCents, cents, formatDate } from "./report-utils";
import type { AccountBalance, Period, Snapshot } from "./report-utils";

export type ReportAnalytics = {
  kind: "income" | "balance";
  asOf: string;
  headline: { label: string; value: number };
  breakdown: { label: string; value: number }[];
  composition: { title: string; items: { label: string; value: number }[] };
  secondary: { label: string; value: number; share: number | null };
  movement: {
    comparisonLabel: string;
    metrics: { label: string; value: number; previous: number }[];
    trendTitle: string;
    trend: { label: string; value: number }[];
  };
};

function dollars(value: number) {
  if (!Number.isSafeInteger(value)) throw new Error("Analytics amount exceeds supported cents precision.");
  return value / 100;
}

function reportAmount(report: Report, id: string, column?: string) {
  const key = column ?? (report.columns.some(item => item.key === "total") ? "total" : report.columns[report.columns.length - 1].key);
  const value = report.lines.find(line => line.id === id)?.values[key];
  if (typeof value !== "number") throw new Error(`Missing analytics amount: ${id}.`);
  return dollars(cents(value));
}

export function previousQuarterEnd(asOf: string) {
  const year = Number(asOf.slice(0, 4)), month = Number(asOf.slice(5, 7));
  return new Date(Date.UTC(year, Math.floor((month - 1) / 3) * 3, 0)).toISOString().slice(0, 10);
}

export function balanceAnalyticsDates(asOf: string, periods: Period[]) {
  if (periods.length > 1) return periods.map(period => period.to);
  const dates = [asOf];
  for (let index = 0; index < 3; index++) dates.unshift(previousQuarterEnd(dates[0]));
  return dates;
}

function balanceTotals(accounts: AccountBalance[]) {
  const total = (types: string[], creditPositive: boolean) => dollars(accounts.filter(row => types.includes(row.account_type)).reduce((sum, row) => sum + accountCents(row, creditPositive), 0));
  return {
    assets: total(["asset"], false),
    liabilities: total(["liability"], true),
    // Unclosed income belongs in equity just as it does in the Balance Sheet.
    equity: total(["equity", "revenue", "expense"], true),
  };
}

export function getBalanceAnalytics(report: Report, asOf: string, previousAccounts: AccountBalance[], trendSnapshots: Snapshot[]): ReportAnalytics {
  const assets = reportAmount(report, "total-assets"), liabilities = reportAmount(report, "total-liabilities"), equity = reportAmount(report, "total-equity"), cash = reportAmount(report, "t-cash");
  const currentAssets = reportAmount(report, "t-current-assets");
  const currentLiabilities = reportAmount(report, "t-current-liabilities");
  const previous = balanceTotals(previousAccounts);
  return {
    kind: "balance", asOf: formatDate(asOf),
    headline: { label: "Total assets", value: assets },
    breakdown: [
      { label: "Current assets", value: currentAssets },
      { label: "Current liabilities", value: currentLiabilities },
      { label: "Working capital", value: dollars(cents(currentAssets) - cents(currentLiabilities)) },
    ],
    composition: { title: "Liabilities and equity", items: [{ label: "Liabilities", value: liabilities }, { label: "Equity", value: equity }] },
    secondary: { label: "Cash", value: cash, share: assets > 0 ? cash / assets : null },
    movement: {
      comparisonLabel: `Compared with ${formatDate(previousQuarterEnd(asOf))}`,
      metrics: [{ label: "Assets", value: assets, previous: previous.assets }, { label: "Liabilities", value: liabilities, previous: previous.liabilities }, { label: "Equity", value: equity, previous: previous.equity }],
      trendTitle: "Total assets",
      trend: trendSnapshots.map(snapshot => ({ label: formatDate(snapshot.period.to), value: balanceTotals(snapshot.accounts).assets })),
    },
  };
}

export function getIncomeAnalytics(report: Report, previousReport: Report): ReportAnalytics {
  const revenue = reportAmount(report, "t-revenue"), operating = reportAmount(report, "total-operating"), net = reportAmount(report, "net-income");
  const multipleYears = new Set(report.columns.map(column => column.sublabel).filter(label => /^\d{4}$/.test(label ?? ""))).size > 1;
  const operatingRows = report.lines.slice(report.lines.findIndex(line => line.id === "operating") + 1,
    report.lines.findIndex(line => line.id === "total-operating"));
  const headings = new Map(operatingRows.filter(line => line.kind === "section").map(line => [line.id, line.label]));
  const operatingItems = operatingRows.filter(line => line.id.startsWith("t-")).map(line => ({
    label: headings.get("s-" + line.id.slice(2)) ?? line.label,
    value: reportAmount(report, line.id),
  }));
  return {
    kind: "income", asOf: report.periodLabel,
    headline: { label: "Revenue", value: revenue },
    breakdown: [
      { label: "Cost of goods sold", value: reportAmount(report, "t-cogs") },
      { label: "Gross profit", value: reportAmount(report, "gross-profit") },
    ],
    composition: { title: "Operating expenses", items: operatingItems },
    secondary: { label: "Net income", value: net, share: revenue > 0 ? net / revenue : null },
    movement: {
      comparisonLabel: `Compared with ${previousReport.periodLabel}`,
      metrics: [{ label: "Revenue", value: revenue, previous: reportAmount(previousReport, "t-revenue") }, { label: "Operating expenses", value: operating, previous: reportAmount(previousReport, "total-operating") }, { label: "Net income", value: net, previous: reportAmount(previousReport, "net-income") }],
      trendTitle: "Net income",
      trend: report.columns.filter(column => column.key !== "total").map(column => ({ label: multipleYears ? `${column.label} ${column.sublabel}` : column.label, value: reportAmount(report, "net-income", column.key) })),
    },
  };
}
