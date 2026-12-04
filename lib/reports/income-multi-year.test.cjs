const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const root = path.resolve(__dirname, "../..");
function loader(mocks = {}) {
  const cache = new Map();
  function load(file) {
    file = path.resolve(root, file);
    if (!path.extname(file)) file += fs.existsSync(file + ".tsx") ? ".tsx" : ".ts";
    if (cache.has(file)) return cache.get(file);
    const mod = { exports: {} };
    const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    const requireLocal = name => Object.hasOwn(mocks, name) ? mocks[name] : name.endsWith(".css") ? {} : name.startsWith("@/") ? load(name.slice(2)) : name.startsWith(".") ? load(path.resolve(path.dirname(file), name)) : require(name);
    new Function("require", "module", "exports", code)(requireLocal, mod, mod.exports);
    cache.set(file, mod.exports);
    return mod.exports;
  }
  return load;
}
const load = loader(), income = load("lib/reports/income-statement.ts"), data = load("lib/reports/statement-data.ts"), routes = load("lib/reports/report-routes.ts");
const range = { year: 2025, from: 1, toYear: 2026, to: 12 };
const options = { ...range, grain: "month", summary: false };

test("Cross-year periods preserve every full month, calendar quarter/year, unique key and leap boundary", () => {
  assert.deepEqual(income.parseIncomeStatementParams({ year: "2025", from: "1", toYear: "2026", to: "12" }, "2026-11-05"), { branch: undefined, ...options });
  const months = income.incomeStatementPeriods(options);
  assert.equal(months.length, 24);
  assert.equal(new Set(months.map(p => p.key)).size, 24);
  assert.deepEqual([months[0].from, months.at(-1).to], ["2025-01-01", "2026-12-31"]);
  assert.deepEqual(months.slice(11, 13).map(p => [p.key, p.label]), [["p12", "Dec 2025"], ["p13", "Jan 2026"]]);
  assert.deepEqual(income.incomeStatementPeriods({ ...options, grain: "year" }).map(p => [p.from, p.to]), [["2025-01-01", "2025-12-31"], ["2026-01-01", "2026-12-31"]]);
  const quarters = income.incomeStatementPeriods({ ...options, year: 2024, from: 11, toYear: 2025, to: 2, grain: "quarter" });
  assert.deepEqual(quarters.map(p => [p.label, p.from, p.to]), [["Q4 2024", "2024-11-01", "2024-12-31"], ["Q1 2025", "2025-01-01", "2025-02-28"]]);
  assert.equal(income.incomeStatementPeriods({ ...options, year: 2023, from: 12, toYear: 2024, to: 2 }).at(-1).to, "2024-02-29");
  assert.deepEqual(data.previousIncomePeriod(range), { key: "p1", label: "2024", from: "2024-01-01", to: "2025-12-31" });
  assert.equal(data.previousIncomePeriod({ year: 2024, from: 2, toYear: 2025, to: 2 }).to, "2024-02-29");
});

const revenueCents = (from, to) => {
  let total = 0;
  for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year++) for (let month = 1; month <= 12; month++) {
    const date = `${year}-${String(month).padStart(2, "0")}-01`;
    if (date >= from && date <= to) total += year * 100 + month;
  }
  return total;
};
const account = (from, to) => [{ account_number: "004.001", account_name: "Synthetic sales", account_type: "revenue", account_subtype: "sales", normal_balance: "credit", total_debit: "0.00", total_credit: (revenueCents(from, to) / 100).toFixed(2), balance: "0.00" }];

test("One batched read covers 24 months and the complete prior range; all views, headings, taxes and comparisons agree", async () => {
  const calls = [];
  const loaders = loader({ "./ledger": {
    getTrialBalances: async (requests, branch) => { calls.push(["balances", requests, branch]); return requests.map(p => account(p.from, p.asOf)); },
    countPostedEntries: async (...args) => { calls.push(["count", ...args]); return 7; },
    getSalesTaxPaymentLines: async (...args) => { calls.push(["tax", ...args]); return [
      { debit: "1.01", credit: "0", state_ref: [income.SALES_TAX_STATES[0].stateRef], journal_entries: { entry_date: "2025-12-15" } },
      { debit: "0", credit: "0.02", state_ref: [income.SALES_TAX_STATES[0].stateRef], journal_entries: { entry_date: "2026-01-15" } },
    ]; },
  } })("lib/reports/statement-loaders.ts");
  const loaded = await loaders.loadIncomeStatementData({ ...range, branch: "Chicago" });
  assert.equal(calls[0][1].length, 25);
  assert.deepEqual(calls[0][1].at(-1), { asOf: "2025-12-31", from: "2024-01-01" });
  assert.equal(calls[0][2], "Chicago");
  assert.deepEqual(calls.slice(1), [["count", "2026-12-31", "2025-01-01", "Chicago"], ["tax", "2025-01-01", "2026-12-31", "Chicago"]]);
  assert.equal(loaded.toYear, 2026);
  for (const grain of ["month", "quarter", "year"]) for (const summary of [false, true]) {
    const built = data.buildIncomeStatementView(loaded, grain, summary), report = built.report;
    assert.equal(report.lines.find(r => r.id === "t-revenue").values.total, revenueCents("2025-01-01", "2026-12-31") / 100);
    assert.equal(report.lines.find(r => r.id === "sales-tax-paid-212.100")?.values.total, summary ? undefined : 0.99);
    assert.equal(built.analytics.movement.metrics[0].previous, revenueCents("2024-01-01", "2025-12-31") / 100);
    assert.equal(built.analytics.movement.comparisonLabel, "Compared with Jan 1, 2024 to Dec 31, 2025");
    assert.deepEqual([...new Set(report.columns.filter(c => c.key !== "total").map(c => grain === "year" ? c.label : c.sublabel))], ["2025", "2026"]);
    assert.match(built.analytics.movement.trend[0].label, /2025/);
    assert.match(built.analytics.movement.trend.at(-1).label, /2026/);
  }
});

test("End year belongs to request identity while view choices and redundant same-year keys do not", () => {
  const params = { year: "2025", from: "1", toYear: "2026", to: "12", branch: "Chicago" };
  const screen = routes.parseReportScreen("/income-statement", params, "2026-11-05");
  assert.match(screen.request, /toYear=2026/);
  assert.equal(routes.parseReportScreen("/income-statement", { ...params, grain: "year", layout: "summary" }, "2026-11-05").request, screen.request);
  assert.notEqual(routes.parseReportScreen("/income-statement", { ...params, toYear: "2025" }, "2026-11-05").request, screen.request);
  assert.equal(routes.parseReportScreen("/income-statement", { ...params, toYear: "2025" }, "2026-11-05").request, routes.parseReportScreen("/income-statement", { year: "2025", from: "1", to: "12", branch: "Chicago" }, "2026-11-05").request);
});

test("Range validation respects the 100-read contract and invalid deep links show an explicit safe fallback", () => {
  assert.equal(income.incomeStatementMonthCount({ year: 2020, from: 1, toYear: 2028, to: 3 }), 99);
  assert.throws(() => income.incomeStatementPeriods({ ...options, year: 2020, toYear: 2028, to: 4 }), /99 months/);
  for (const input of [{ year: "2026", toYear: "2025" }, { year: "2020", toYear: "9999" }]) {
    const parsed = income.parseIncomeStatementParams(input, "2026-11-05");
    assert.deepEqual([parsed.year, parsed.from, parsed.to, parsed.toYear], [2026, 1, 11, undefined]);
    assert.match(parsed.periodError, /Showing the current year to date/);
    assert.equal(income.incomeStatementPeriods(parsed).length, 11);
    assert.doesNotThrow(() => routes.parseReportScreen("/income-statement", input, "2026-11-05"));
  }
});

test("Custom picker renders separate years, full range, and presets that leave multi-year scope", () => {
  const filters = load("components/ReportFilters.tsx");
  const html = renderToStaticMarkup(React.createElement(filters.ReportFilters, { options }));
  assert.match(html, /Start year/); assert.match(html, /End year/);
  assert.match(html, /name="year"[^>]*value="2025"/); assert.match(html, /name="toYear"[^>]*value="2026"/);
  assert.match(html, /Jan 1, 2025 - Dec 31, 2026/);
  assert.ok(html.indexOf('name="toYear"') < html.indexOf('date-fill-presets'));
  assert.match(html, /type="button" class="preset-link" aria-pressed="false">Last year/);
  assert.doesNotMatch(html, /href=/);
  const invalid = income.parseIncomeStatementParams({ year: "2026", toYear: "2025" }, "2026-11-05");
  const invalidHtml = renderToStaticMarkup(React.createElement(filters.ReportFilters, { options: invalid }));
  assert.match(invalidHtml, /role="alert"[^>]*>That period is invalid/);
});
