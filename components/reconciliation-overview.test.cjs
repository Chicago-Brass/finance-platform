const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const root = path.resolve(__dirname, ".."), cache = new Map();
let options;
let search = new URLSearchParams(), statementFixture;

function load(file) {
  if (file.endsWith(".css")) return {};
  if (!path.extname(file)) file += fs.existsSync(file + ".tsx") ? ".tsx" : ".ts";
  if (cache.has(file)) return cache.get(file);
  const mod = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const requireLocal = name => name === "react" ? React
    : name === "next/navigation" ? { useSearchParams: () => search }
    : name === "./ReportData" ? { useReportPeek: () => url => statementFixture && url.includes("kind=statement")
      ? { records: [], total: 0, next: null, summary: {}, options: { months: [] }, statement: statementFixture } : undefined,
      useReportRead: () => async () => {}, useReportRefresh: () => () => {}, useReportRevision: () => 0 }
    : name === "./SearchableSelect" ? { SearchableSelect: props => { options = props.options; return null; } }
    : name.startsWith("@/") ? load(path.join(root, name.slice(2)))
    : name.startsWith(".") ? load(path.resolve(path.dirname(file), name)) : require(name);
  new Function("require", "module", "exports", code)(requireLocal, mod, mod.exports);
  cache.set(file, mod.exports);
  return mod.exports;
}

const { ReconciliationOverview } = load(path.join(__dirname, "ReconciliationOverview.tsx"));
const accounts = ["112.100", "112.200", "112.300", "231.100", "231.101", "231.102"].map(code => ({
  code, name: `Account ${code}`, ledger_cents: 0, last_statement_end: null, last_ending_cents: null,
  unreconciled_count: 0, unreconciled_cents: 0,
}));

test("reconciliation offers the four statement accounts while preserving saved history", () => {
  const history = [{ id: "saved", account_code: "112.200", statement_start: "2026-01-01", statement_end: "2026-01-31",
    opening_cents: 0, ending_cents: 0, finished_at: "2026-02-01T12:00:00Z" }];
  const html = renderToStaticMarkup(React.createElement(ReconciliationOverview, {
    initialData: { canManage: true, accounts, draft: null, history, historyCount: 1 },
  }));
  const accountTable = html.split('aria-label="Reconciliation accounts"')[1].split("</table>")[0];
  for (const code of ["112.200", "231.100"]) assert(!accountTable.includes(code));
  for (const code of ["112.100", "112.300", "231.101", "231.102"]) assert(accountTable.includes(code));
  assert.deepEqual(options.map(option => option.value), ["", "112.100", "112.300", "231.101", "231.102"]);
  assert.match(html, /View Account 112\.200 statement ending/);
});

test("Payment-date statement keeps its header to account and dates while retaining the basis in the body", () => {
  search = new URLSearchParams({ log: "178b3462-6435-41ea-91fc-82c349302a24", logAccount: "112.100" });
  statementFixture = { id: search.get("log"), account_code: "112.100", statement_start: "2032-01-01", statement_end: "2032-01-31",
    opening_cents: 0, ending_cents: 0, difference: 0, activityCounts: { reconciled: { count: 0, amount: 0 }, outstanding: { count: 1, amount: -2500 } }, finished_at: "2032-02-01T00:00:00Z", reconciliation_basis: "payment_date" };
  try {
    const html = renderToStaticMarkup(React.createElement(ReconciliationOverview, { initialData: { canManage: false, accounts, draft: null, history: [], historyCount: 0 } }));
    const header = html.match(/<header class="drill-header">[\s\S]*?<\/header>/)[0];
    assert.match(header, />Account 112\.100<\/h2><div>Jan 1, 2032 to Jan 31, 2032<\/div>/);
    assert.doesNotMatch(header, /Payment-date run/);
    assert.deepEqual(options, [
      { value: "reconciled", label: "Reconciled (0)" },
      { value: "outstanding", label: "Outstanding (1)" },
    ]);
    assert.doesNotMatch(html, /reconcile-statement-activity/);
    assert.match(html, /<p class="sidebar-context-label">Payment-date run<\/p>/);
  } finally { search = new URLSearchParams(); statementFixture = undefined; }
});

test("history displays a statement range and navigation only for multiple pages", () => {
  const data = { canManage: false, accounts, draft: null, history: [{
    id: "saved", account_code: "112.100", statement_start: "2026-01-01", statement_end: "2026-01-31",
    opening_cents: 0, ending_cents: 0, finished_at: "2026-02-01T12:00:00Z",
  }], historyCount: 26 };
  const render = () => renderToStaticMarkup(React.createElement(ReconciliationOverview, { initialData: data }));
  const first = render();
  assert.match(first, /1–1 of 26 statements/);
  assert.match(first, /aria-label="Statement history pagination"/);
  assert.match(first, /class="fin-table ledger-data-table"/);
  assert.match(first, /aria-current="page">1 \/ 2/);
  data.historyCount = 1;
  const single = render();
  assert.match(single, /1–1 of 1 statement</);
  assert.doesNotMatch(single, /aria-label="Statement history pagination"/);
});
