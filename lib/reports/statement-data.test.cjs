const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function loader(mocks = {}) {
  mocks = { "./report-session": { ledgerRead: read => read({ rpc: async () => ({ data: [] }) }) }, ...mocks };
  const cache = new Map();
  function load(file) {
    file = path.resolve(__dirname, file);
    if (cache.has(file)) return cache.get(file);
    const module = { exports: {} };
    const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    new Function('require', 'module', 'exports', output)(specifier => mocks[specifier] ?? (specifier.startsWith('.') ? load(path.resolve(path.dirname(file), specifier + '.ts')) : require(specifier)), module, module.exports);
    cache.set(file, module.exports);
    return module.exports;
  }
  return load;
}

const load = loader();
const data = load('statement-data.ts'), income = load('income-statement.ts'), balance = load('balance-sheet.ts'), analytics = load('analytics.ts'), utils = load('report-utils.ts');

// Synthetic ledger: every account type, cents that do not add cleanly as floats, and activity across three years.
const accounts = [
  ['112.100', 'asset', 'bank'], ['121.100', 'asset', 'receivable'], ['131.100', 'asset', 'inventory'], ['211.100', 'liability', 'payable'],
  ['231.100', 'liability', 'credit_card'], ['311.200', 'equity', 'capital'], ['004.001', 'revenue', 'sales'], ['010.003', 'revenue', 'other_income'],
  ['004.010', 'expense', 'cogs'], ['005.002', 'expense', 'payroll'], ['006.002', 'expense', 'opex'], ['007.003', 'expense', 'opex'], ['008.001', 'expense', 'opex'], ['011.001', 'expense', 'income_tax'],
].map(([code, type, subtype]) => ({ account_number: code, account_name: `Account ${code}`, account_type: type, account_subtype: subtype, normal_balance: ['asset', 'expense'].includes(type) ? 'debit' : 'credit' }));
const postings = [];
let seed = 7;
const next = () => (seed = (seed * 48271) % 2147483647);
for (let day = Date.UTC(2023, 11, 1); day <= Date.UTC(2026, 10, 4); day += 86400000 * 3) {
  const date = new Date(day).toISOString().slice(0, 10);
  const debit = accounts[next() % accounts.length].account_number, credit = accounts[next() % accounts.length].account_number;
  const amount = (next() % 500000) + [10, 20, 1, 99][next() % 4];
  if (debit !== credit) postings.push({ date, debit, credit, amount });
}
const money = value => `${value < 0 ? '-' : ''}${Math.floor(Math.abs(value) / 100)}.${String(Math.abs(value) % 100).padStart(2, '0')}`;
function trialBalance(asOf, from) {
  return accounts.map(account => {
    let debit = 0, credit = 0;
    for (const posting of postings) {
      if (posting.date > asOf || (from && posting.date < from)) continue;
      if (posting.debit === account.account_number) debit += posting.amount;
      if (posting.credit === account.account_number) credit += posting.amount;
    }
    return { ...account, total_debit: money(debit), total_credit: money(credit), balance: money(account.normal_balance === 'debit' ? debit - credit : credit - debit) };
  });
}

// The page logic before view switching moved to the browser: one trial-balance read per column.
function serverIncome(options) {
  const periods = income.incomeStatementPeriods(options);
  const previousOptions = { ...options, year: options.year - 1, grain: 'year' };
  const previousPeriod = income.incomeStatementPeriods(previousOptions)[0];
  const report = income.getIncomeStatement(options, periods.map(period => ({ period, accounts: trialBalance(period.to, period.from) })), 7);
  const previousReport = income.getIncomeStatement(previousOptions, [{ period: previousPeriod, accounts: trialBalance(previousPeriod.to, previousPeriod.from) }], 0);
  return { report, analytics: analytics.getIncomeAnalytics(report, previousReport) };
}
function serverBalance(options) {
  const periods = balance.balanceSheetPeriods(options);
  const columnYears = [...new Set(periods.map(period => Number(period.to.slice(0, 4))))];
  const snapshots = periods.map(period => ({ period, accounts: trialBalance(period.to, null) }));
  const priorYears = new Map(columnYears.map(year => [year, trialBalance(`${year - 1}-12-31`, null)]));
  const report = balance.getBalanceSheet(options, snapshots, priorYears, 9);
  const trend = analytics.balanceAnalyticsDates(options.asOf, periods).map(date => ({ period: { key: date, label: utils.formatDate(date), from: date, to: date }, accounts: trialBalance(date, null) }));
  return { report, analytics: analytics.getBalanceAnalytics(report, options.asOf, trialBalance(analytics.previousQuarterEnd(options.asOf), null), trend) };
}

test('Monthly activity sums into exact quarter and year totals in cents', () => {
  const row = (debit, credit) => ({ account_number: '004.001', account_name: 'Sales', account_type: 'revenue', account_subtype: 'sales', normal_balance: 'credit', total_debit: debit, total_credit: credit, balance: '0.00' });
  const months = [['0.10', '0.20'], ['0.20', '0.10'], ['0.70', '1.05']].map(([debit, credit], index) => ({ period: { key: `p${index + 1}`, label: '', from: `2026-0${index + 1}-01`, to: `2026-0${index + 1}-28` }, accounts: [row(debit, credit)] }));
  const [quarter] = data.combineMonths(months, [{ key: 'p1', label: 'Q1', from: '2026-01-01', to: '2026-03-31' }]);
  assert.deepEqual([quarter.accounts[0].total_debit, quarter.accounts[0].total_credit], ['1.00', '1.35']);
  const [february] = data.combineMonths(months, [{ key: 'p2', label: 'Feb', from: '2026-02-01', to: '2026-02-28' }]);
  assert.deepEqual([february.accounts[0].total_debit, february.accounts[0].total_credit], ['0.20', '0.10']);
});

test('Every Income Statement view built in the browser matches the per-column server reads', () => {
  for (const range of [{ year: 2026, from: 1, to: 11 }, { year: 2025, from: 1, to: 12 }, { year: 2026, from: 4, to: 8 }, { year: 2024, from: 2, to: 2 }]) {
    const months = data.incomeStatementMonths(range).map(period => ({ period, accounts: trialBalance(period.to, period.from) }));
    const previous = data.previousIncomePeriod(range);
    const loaded = { ...range, months, previous: trialBalance(previous.to, previous.from), posted: 7 };
    for (const grain of ['month', 'quarter', 'year']) for (const summary of [false, true]) {
      const view = data.buildIncomeStatementView(loaded, grain, summary);
      const expected = serverIncome({ ...range, grain, summary });
      assert.deepEqual(view.report, expected.report, `${range.year} ${range.from}-${range.to} ${grain} ${summary}`);
      assert.deepEqual(view.analytics, expected.analytics);
      assert.deepEqual(view.options, { ...range, branch: undefined, grain, summary });
    }
  }
});

test('Every Balance Sheet view built in the browser matches the per-date server reads', () => {
  for (const asOf of ['2026-11-04', '2025-12-31', '2026-02-14', '2026-01-01', '2024-02-29', '2026-03-31']) {
    const dates = data.balanceSheetDates(asOf);
    assert.deepEqual(dates, [...new Set(dates)].sort());
    const loaded = { asOf, balances: Object.fromEntries(dates.map(date => [date, trialBalance(date, null)])), posted: 9 };
    for (const grain of ['single', 'month', 'quarter', 'year']) for (const summary of [false, true]) {
      const view = data.buildBalanceSheetView(loaded, grain, summary);
      const expected = serverBalance({ asOf, grain, summary });
      assert.deepEqual(view.report, expected.report, `${asOf} ${grain} ${summary}`);
      assert.deepEqual(view.analytics, expected.analytics);
    }
  }
  assert.throws(() => data.buildBalanceSheetView({ asOf: '2026-11-04', balances: {}, posted: 0 }, 'single', false), /Missing balances/);
});

test('Loaders read each data window once, independent of the selected view', async () => {
  const calls = [];
  let batches = 0;
  const loaders = loader({ './ledger': { getInventoryCommitment: async () => null, getTrialBalances: async requests => { batches++; return requests.map(item => { calls.push([item.asOf, item.from]); return []; }); }, countPostedEntries: async (...args) => { calls.push(['count', ...args]); return 3; } } })('statement-loaders.ts');
  const incomeData = await loaders.loadIncomeStatementData({ year: 2024, from: 2, to: 3, grain: 'quarter', summary: true });
  assert.deepEqual(calls, [['2024-02-29', '2024-02-01'], ['2024-03-31', '2024-03-01'], ['2023-03-31', '2023-02-01'], ['count', '2024-03-31', '2024-02-01', undefined]]);
  assert.equal(incomeData.posted, 3);
  calls.length = 0;
  const balanceData = await loaders.loadBalanceSheetData('2026-04-15');
  assert.deepEqual(calls.filter(call => call[0] !== 'count').map(call => call[0]), ['2023-12-31', '2024-12-31', '2025-09-30', '2025-12-31', '2026-01-31', '2026-02-28', '2026-03-31', '2026-04-15']);
  assert.ok(calls.filter(call => call[0] !== 'count').every(call => call[1] === null));
  assert.deepEqual(calls.find(call => call[0] === 'count'), ['count', '2026-04-15', null, undefined]);
  assert.equal(balanceData.posted, 3);
  assert.equal(batches, 2, 'one trial-balance round trip per statement');
});


test('Statement loaders scope every snapshot and posted count to the selected branch', async () => {
  const calls=[];
  const loaders=loader({'./ledger':{
    getTrialBalances:async(requests,branch)=>{calls.push(['balances',branch]);return requests.map(()=>[]);},
    countPostedEntries:async(asOf,from,branch)=>{calls.push(['count',branch]);return 0;},
  }})('statement-loaders.ts');
  const incomeData=await loaders.loadIncomeStatementData({year:2026,from:1,to:1,branch:'Chicago'});
  const balanceData=await loaders.loadBalanceSheetData('2026-01-31','Chicago');
  assert.deepEqual(calls,[['balances','Chicago'],['count','Chicago'],['balances','Chicago'],['count','Chicago']]);
  for (const view of [data.buildIncomeStatementView(incomeData,'month',false),data.buildBalanceSheetView(balanceData,'single',false)]) {
    assert.equal(view.options.branch,'Chicago');
    assert.equal(view.report.entity,'Chicago Brass Inc. - Chicago');
  }
});

test('State sales taxes are excluded from all Income Statement rows, totals and analytics', async () => {
  const taxes = [
    ['007.008', 'Illinois Sales Tax Expense', '105.15'],
    ['007.009', 'Wisconsin Sales Tax Expense', '40.25'],
    ['007.010', 'Minnesota Sales Tax Expense', '12.60'],
  ];
  const loaders = loader({ './ledger': {
    getTrialBalances: async requests => requests.map(({ asOf, from }) => [
      ...trialBalance(asOf, from),
      ...taxes.map(([account_number, account_name, total_debit]) => ({
        account_number, account_name, account_type:'expense', account_subtype:'opex',
        normal_balance:'debit', total_debit, total_credit:'0.00', balance:total_debit,
      })),
    ]),
    countPostedEntries: async () => 7,
  } })('statement-loaders.ts');
  const loaded = await loaders.loadIncomeStatementData({ year: 2026, from: 1, to: 2 });
  loaded.salesMilestones = [];
  const withoutTaxes = rows => rows.filter(row => !taxes.some(([code]) => code === row.account_number));
  const baseline = {
    ...loaded, previous: withoutTaxes(loaded.previous),
    months: loaded.months.map(month => ({ ...month, accounts: withoutTaxes(month.accounts) })),
  };
  for (const basis of ['Delivered', 'Converted', 'Original']) for (const grain of ['month', 'quarter', 'year']) for (const summary of [false, true]) {
    const actual = data.buildIncomeStatementView(loaded, grain, summary, basis);
    const expected = data.buildIncomeStatementView(baseline, grain, summary, basis);
    assert.deepEqual(actual.report.lines, expected.report.lines);
    assert.deepEqual(actual.analytics, expected.analytics);
    assert.equal(actual.report.lines.some(row => row.id === 't-sales-tax-expense'), false);
  }
});

test('commitment memo never changes totals or projects onto branches or earlier periods', () => {
  const options = { asOf: '2026-03-31', grain: 'month', summary: false };
  const snapshots = balance.balanceSheetPeriods(options).map(period => ({ period, accounts: trialBalance(period.to) }));
  const render = (memo, branch) => balance.getBalanceSheet({ ...options, branch }, snapshots, new Map([[2026, []]]), 0, memo).lines;
  const memo = { asOf: '2026-03-30', cents: 12345 };
  const rows = render(memo);
  assert.deepEqual(rows.find(row => row.id === 'committed-memo').values, { p2: 123.45 });
  assert.deepEqual(rows.filter(row => row.id !== 'committed-memo'), render());
  assert.deepEqual(render(memo, 'Chicago'), render());
  assert.deepEqual(render({ ...memo, asOf: '2026-04-01' }), render());
});

test('inventory shows the memo at account depth before posted balances and totals only ledger activity', () => {
  const options = { asOf: '2026-03-31', grain: 'single', summary: false };
  const [period] = balance.balanceSheetPeriods(options);
  const inventory = ['131.100', '131.200', '131.300', '131.400'].map((account_number, i) => ({
    ...accounts[2], account_number, total_debit: money(i * 100), total_credit: '0.00', balance: money(i * 100),
  }));
  const report = balance.getBalanceSheet(options, [{ period, accounts: inventory }], new Map([[2026, []]]), 0,
    { asOf: period.to, cents: 12345 });
  const start = report.lines.findIndex(row => row.id === 's-inventory');
  const rows = report.lines.slice(start, start + 6);
  assert.deepEqual(rows.map(row => row.id), ['s-inventory', 'committed-memo', '131.200', '131.300', '131.400', 't-inventory']);
  assert.ok(rows.slice(1, 5).every(row => row.depth === rows[0].depth + 1));
  assert.equal(rows[1].label, "131.100  Inventory - Committed");
  assert.equal(rows[5].values.p0, 6);
});

test('memo detail matches the displayed snapshot and retains shipped orders for inspection', () => {
  const { matchesMemo, commitmentRows } = load('commitments.ts');
  const memo = { asOf: '2026-12-16', cents: 450 };
  const orders = [
    { id:'recOPEN', date:'2026-05-01', ordered:650, shipped:200, remaining:450, units:10 },
    { id:'recDONE', date:'2026-03-20', ordered:300, shipped:300, remaining:0, units:0 },
  ];
  const detail = { ...memo, orders };
  assert.equal(matchesMemo(memo, detail), true);
  assert.equal(matchesMemo(memo, { ...detail, asOf:'2026-12-17' }), false);
  assert.equal(matchesMemo(memo, { ...detail, orders:orders.slice(1) }), false);
  assert.equal(matchesMemo(memo, { ...detail, orders:[{...orders[0], shipped:300}] }), false);
  assert.deepEqual(commitmentRows(orders, false, ''), [orders[0]]);
  assert.deepEqual(commitmentRows(orders, true, 'done'), [orders[1]]);
  assert.deepEqual(commitmentRows(orders, true, '2026-05'), [orders[0]]);
});

test('Delivered replaces seven accounts exactly once before rollup, Original preserves the posted report', () => {
  const range = {year: 2026, from: 1, to: 2};
  const codes = ['004.001','004.002','004.003','004.010','004.011','922.000','004.012','009.102'];
  const months = data.incomeStatementMonths(range).map(period => ({period, accounts: codes.map((account_number,i) => ({
    account_number, account_name: account_number, account_type: i<3?'revenue':'expense',
    account_subtype: i<3?'sales':account_number==='009.102'?'operating':'cogs', normal_balance:i<3?'credit':'debit',
    total_debit:i<3?'0':'10', total_credit:i<3?'100':'0', balance:i<3?'100':'10',
  }))}));
  const snapshot = {...range, months, previous: [], posted: 7};
  const salesMilestones = [
    {month:'2026-01-01',milestone:'delivered-inventory',amount:'-27524.21'},
    {month:'2026-02-01',milestone:'delivered-inventory',amount:'4025.24'},
    {month:'2026-01-01',milestone:'converted',amount:'98765'},
    {month:'2026-01-01',milestone:'delivered',amount:'100.005'},
    {month:'2026-02-01',milestone:'delivered',amount:'-20.005'},
    {month:'2026-02-01',milestone:'delivered-freight',amount:'20.18'},
    {month:'2026-01-01',milestone:'delivered-cogs',amount:'50'},
    {month:'2026-02-01',milestone:'delivered-cogs',amount:'-12'},
    {month:'2026-01-01',milestone:'delivered-discounts',amount:'-15.32'},
    {month:'2026-02-01',milestone:'delivered-freight-in',amount:'31.01'},
  ];
  salesMilestones.push(
    {month:'2026-01-01',milestone:'converted-coordination',amount:'300'},
    {month:'2026-01-01',milestone:'converted-freight',amount:'50'},
    {month:'2026-01-01',milestone:'converted-cogs',amount:'200'},
  );
  const loaded = {...snapshot,salesMilestones};
  for (const summary of [false,true]) for (const grain of ['month','quarter','year']) {
    const { report, analytics } = data.buildIncomeStatementView(loaded,grain,summary);
    const original = data.buildIncomeStatementView(loaded,grain,summary,"Original");
    assert.deepEqual(original,data.buildIncomeStatementView(snapshot,grain,summary));
    const get = id => report.lines.find(line=>line.id===id);
    const amount = id => get(id).values[report.columns.at(-1).key];
    assert.equal(amount('t-revenue'),100.18);
    assert.equal(amount('t-cogs'),73.69);
    assert.equal(amount('gross-profit'),26.49);
    assert.equal(amount('net-income'),23525.46);
    assert.equal(analytics.headline.value,100.18);
    assert.equal(analytics.secondary.value,23525.46);
    assert.equal(original.analytics.headline.value,600);
    const converted = data.buildIncomeStatementView(loaded,grain,summary,"Converted");
    assert.equal(converted.analytics.headline.value,99115);
    assert.equal(converted.report.lines.find(line=>line.id==='t-cogs').values[report.columns.at(-1).key],235.69);
    assert.match(converted.report.basis,/^Converted/);
    if (!summary) assert.equal(converted.report.lines.find(line=>line.id==='004.010').salesMilestone,'converted-cogs');
    assert.equal(report.lines.filter(line=>line.salesMilestone).length,summary?0:7);
    assert.ok(!report.lines.some(line=>line.salesMilestone==='converted'));
    if (!summary) {
      assert.deepEqual(report.lines.filter(line=>line.accountCode).map(line=>line.id),codes);
      assert.equal(get('004.001').salesMilestone,'delivered');
      assert.equal(amount('004.002'),0);
      assert.equal(amount('004.012'),20);
      assert.equal(amount('009.102'),-23498.97);
      if (grain==='month') assert.deepEqual(get('004.001').values,{p1:100.01,p2:-20.01,total:80});
    }
  }
  assert.equal(data.supportsDelivered({...range,toYear:2027}),false);
  assert.equal(data.supportsDelivered({...range,year:2025}),false);
});

test("each Delivered override and Converted history link to their own source record", () => {
  const { deliveredByAccount, salesMilestoneSourceUrl, isInvoiceCost } = loader()("sales-milestones.ts");
  const mta = "tblDhJAJFVYBQ4plD", invoice = "tbldQXuqNEp8G5pfs";
  const mapping = [
    ["004.001","delivered",mta], ["004.002","delivered-coordination","tblKAChQnBIblK2gS"],
    ["004.003","delivered-freight",mta], ["004.010","delivered-cogs",mta],
    ["004.011","delivered-discounts",invoice], ["922.000","delivered-freight-in",invoice],
    ["009.102","delivered-inventory","tblWJa1fBZ5N3Gr2R"],
  ];
  assert.equal(salesMilestoneSourceUrl("converted-coordination","rec00000000000001"),
    "https://airtable.com/app0Q1UMEdUeWl538/tblKAChQnBIblK2gS/rec00000000000001");
  assert.equal(deliveredByAccount.size, mapping.length);
  for (const [account,key,table] of mapping) {
    assert.equal(deliveredByAccount.get(account), key);
    assert.equal(isInvoiceCost(key), table === invoice);
    assert.equal(salesMilestoneSourceUrl(key, "rec00000000000001"),
      "https://airtable.com/" + (account==="009.102"?"appHRH3XsxSDnNc6u":"app0Q1UMEdUeWl538") + "/" + table + "/rec00000000000001");
  }
  assert.equal(salesMilestoneSourceUrl("converted","rec00000000000001"), salesMilestoneSourceUrl("delivered","rec00000000000001"));
});

test('Freight Out follows Freight In in COGS and reduces gross profit exactly once', () => {
  const range = { year: 2026, from: 1, to: 2 };
  const expense = (account_number, account_subtype, balance) => ({
    account_number, account_name: account_number, account_type: 'expense', account_subtype,
    normal_balance: 'debit', total_debit: balance, total_credit: '0', balance,
  });
  const months = data.incomeStatementMonths(range).map((period, i) => ({ period, accounts: [
    expense('004.013', 'opex', i ? '5.30' : '10.20'), expense('009.005', 'opex', '1.00'),
    expense('922.000', 'cogs', '2.00'), expense('004.015', 'cogs', '3.00'),
  ] }));
  const source = { ...range, months, previous: [], posted: 2,
    salesMilestones: [{ month: '2026-01-01', milestone: 'delivered-freight-in', amount: '6.00' }] };
  for (const basis of ['Delivered', 'Converted', 'Original']) for (const grain of ['month', 'quarter', 'year']) for (const summary of [true, false]) {
    const { report } = data.buildIncomeStatementView(source, grain, summary, basis);
    const ids = report.lines.map(row => row.id);
    const value = id => report.lines.find(row => row.id === id).values[report.columns.at(-1).key];
    if (!summary) {
      assert.equal(ids.filter(id => id === '004.013').length, 1);
      assert.equal(ids[ids.indexOf('922.000') + 1], '004.013');
      assert.equal(value('004.013'), 15.50);
    }
    const cogs = basis !== 'Original' ? 27.50 : 25.50;
    assert.equal(value('t-cogs'), cogs);
    assert.equal(value('gross-profit'), -cogs);
    assert.equal(value('total-operating'), 2);
    assert.equal(value('net-income'), -cogs - 2);
  }
});
