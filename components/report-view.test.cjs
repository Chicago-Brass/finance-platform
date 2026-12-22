const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const root = path.resolve(__dirname, '..');
const cache = new Map();
function load(file) {
  if (!path.extname(file)) file += fs.existsSync(file + '.tsx') ? '.tsx' : '.ts';
  if (cache.has(file)) return cache.get(file);
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const localRequire = specifier => specifier.endsWith(".css") ? {} : specifier.startsWith('@/') ? load(path.join(root, specifier.slice(2))) : specifier.startsWith('.') ? load(path.resolve(path.dirname(file), specifier)) : require(specifier);
  new Function('require', 'module', 'exports', code)(localRequire, module, module.exports);
  cache.set(file, module.exports);
  return module.exports;
}
const view = load(path.join(__dirname, 'ReportView.tsx'));
const analytics = load(path.join(__dirname, 'ReportAnalytics.tsx'));
const drawer = load(path.join(__dirname, 'AccountDrawer.tsx'));
const emptySidebarFilters = { query: '', month: '', account: '', offset: '', side: 'all', outcome: 'all' };

test('Converted and Delivered rows use distinct in-place drill targets', () => {
  const report = { title: 'Income Statement', columns: [{key:'total',label:'2026'}], checks: [], lines: [
    { id:'004.001', accountCode:'004.001', label:'Product Revenue', kind:'account', depth:1, values:{total:100} },
    { id:'004.001C', salesMilestone:'converted', label:'Product Revenue (Converted)', kind:'account', depth:2, values:{total:40} },
    { id:'004.001D', salesMilestone:'delivered', label:'Product Revenue (Delivered)', kind:'account', depth:2, values:{total:30} },
  ] };
  assert.deepEqual(view.drillTargets(report).map(({ code, salesMilestone, total }) => [code, salesMilestone, total]), [
    ['004.001', undefined, undefined], ['004.001C', 'converted', 40], ['004.001D', 'delivered', 30],
  ]);
  const markup = renderToStaticMarkup(React.createElement(view.ReportView, { report, display: display(),
    drill:{ mode:'period', from:'2026-01-01', to:'2026-12-31' } }));
  for (const code of ['004.001C', '004.001D']) assert.ok(markup.includes(`aria-haspopup="dialog" aria-expanded="false" title="Open ${code} details"`));
});
const pendingSidebar = { records: [], total: 0, next: null, summary: {}, options: { months: [] }, pending: true, error: false, loadingMore: false, moreError: false,
  scrollRef: { current: null }, sentinelRef: { current: null }, loadMore: async () => {}, retry() {}, exportAll: async () => [] };
load(path.join(__dirname, 'ReportData.tsx')).useReportQuery = () => ({ data: undefined, pending: true, error: false, retry() {} });
const sidebarHooks = load(path.join(__dirname, 'useSidebarRecords.ts'));
sidebarHooks.useSidebarFilters = () => ({ filters: emptySidebarFilters, setFilters() {}, filtered: false });
sidebarHooks.useSidebarRecords = () => pendingSidebar;

load(path.join(__dirname, 'ReportNavigation.tsx')).useReportNavigate = () => () => {};
const workspace = load(path.join(__dirname, 'StatementWorkspace.tsx'));
const display = patch => ({ query: '', collapsed: new Set(), setQuery() {}, setCollapsed() {}, ...patch });
const format = load(path.join(root, 'lib/format.ts'));
const line = (id, kind, depth, values = {}, accountCode) => ({ id, label: id, kind, depth, values, accountCode });
const lines = [
  line('Revenue', 'section', 0), line('Zero', 'account', 1, {a:0,b:0}, '004.001'),
  line('Unavailable', 'account', 1, {a:null,b:null}, '004.002'), line('Returns', 'account', 1, {a:-12.34,b:0}, '004.006'),
  line('Revenue total', 'subtotal', 0, {a:-12.34,b:0}), line('Operating expenses', 'section', 0),
  line('Personnel', 'section', 1), line('Salary', 'account', 2, {a:25,b:30}, '005.002'),
  line('Personnel total', 'subtotal', 1, {a:25,b:30}), line('Net income', 'grandTotal', 0, {a:-37.34,b:-30}),
];

test('Deferred sales tax remains drillable and distinct from state payables through a partial shipment', () => {
  const { getBalanceSheet } = load(path.join(root, 'lib/reports/balance-sheet.ts'));
  const balances = (key, to, shipped) => ({
    period: {key, label:key, from:'2026-01-01', to},
    accounts: [
      ['121.100','Receivable','asset','receivable',108,0],
      ['004.001','Product Sales','revenue','sales',0,100],
      ['212.100','Illinois Sales Tax Payable','liability','tax_payable',0,shipped],
      ['212.900','Deferred Sales Tax','liability','tax_payable',shipped,8],
    ].map(([account_number,account_name,account_type,account_subtype,total_debit,total_credit]) =>
      ({account_number,account_name,account_type,account_subtype,total_debit,total_credit})),
  });
  for (const summary of [false, true]) {
    const report = getBalanceSheet({asOf:'2026-03-31', grain:'month', summary},
      [balances('billed','2026-01-31',0),balances('partial','2026-02-28',3.01),balances('shipped','2026-03-31',8)], new Map([[2026,[]]]), 3);
    const values = id => report.lines.find(row => row.id === id).values;
    assert.deepEqual(values('t-tax_payable'), {billed:0,partial:3.01,shipped:8});
    assert.deepEqual(values('t-deferred-tax'), {billed:8,partial:4.99,shipped:0});
    assert.deepEqual(values('t-current-liabilities'), {billed:8,partial:8,shipped:8});
    assert.ok(report.checks[0].ok);
    if (!summary) {
      assert.deepEqual(Object.values(values('212.900')).map(format.formatReportAmount), ['$8.00','$4.99','$0.00']);
      assert.deepEqual(view.drillTargets(report).filter(target => target.code.startsWith('212.')).map(target => target.code),
        ['212.100','212.900']);
      const markup = renderToStaticMarkup(React.createElement(view.ReportView, {report,display:display(),
        drill:{mode:'balance',from:'2026-01-01',to:'2026-03-31'}}));
      assert.match(markup, /title="Open 212\.900 details"/);
    }
  }
});

test('Account drawer opens its header immediately with separate loading areas and no false zero amounts', () => {
  const markup = renderToStaticMarkup(React.createElement(drawer.AccountDrawer, {
    target: { code: '112.100', label: 'Operating bank' }, range: { mode: 'period', from: '2026-01-01', to: '2026-11-05' },
    onSelect: () => {}, onClose: () => {},
  }));
  assert.match(markup, /Operating bank/);
  assert.match(markup, /Loading account totals/);
  assert.match(markup, /Loading records/);
  assert.match(markup, /Filter sidebar records/);
  assert.match(markup, /aria-label="Full account period summary"[^>]*aria-busy="true"/);
  assert.doesNotMatch(markup, /No posted lines|\$0\.00/);
});

test('Account filters preserve derived totals, missing values and nonzero periods', () => {
  const filtered = view.filterReportLines(lines, '');
  assert.ok(filtered.some(item => item.id === 'Zero'));
  assert.ok(filtered.some(item => item.id === 'Unavailable'));
  assert.ok(filtered.some(item => item.id === 'Returns'));
  assert.equal(filtered.at(-1), lines.at(-1));
  assert.deepEqual(filtered.at(-1).values, {a:-37.34,b:-30});
  const codeMatch = view.filterReportLines(lines, ' 004.006 ');
  assert.deepEqual(codeMatch.map(item => item.id), ['Returns']);
});

test('Account search returns only matching rows, including derived account labels, and clearing restores the report', () => {
  const source = [...lines, line('Illinois Sales Tax Expense', 'account', 1, {a:0,b:0})];
  const original = structuredClone(source);
  for (const [query, expected] of [
    ['  rEtUrNs  ', ['Returns']], ['004.006', ['Returns']],
    ['Zero', ['Zero']], ['Unavailable', ['Unavailable']],
    ['Illinois', ['Illinois Sales Tax Expense']],
    ['Revenue', []], ['no such account', []],
  ]) {
    assert.deepEqual(view.filterReportLines(source, query).map(item => item.id), expected);
  }
  assert.deepEqual(view.filterReportLines(source, '   '), source);
  assert.deepEqual(view.filterReportLines(source, ''), source);
  assert.deepEqual(source, original, 'display searches never change source amounts or rows');
  const summary = source.map(({accountCode, ...row}) => row);
  assert.deepEqual(view.filterReportLines(summary, 'Returns'), summary, 'disabled Summary search ignores retained Details text');
});

test('Income Statement and Balance Sheet searches hide headings, all totals and full-report success summaries', () => {
  for (const title of ['Income Statement', 'Balance Sheet']) {
    const report = { title, columns: [{key:'a',label:'2026',kind:'amount'}], lines, checks: [{ok:true,label:'Gross margin',detail:'All accounts'}] };
    const markup = renderToStaticMarkup(React.createElement(view.ReportView, { report, display: display({query:'Returns',collapsed:view.collapsibleIds(lines)}) }));
    assert.match(markup, /data-account="004.006"/);
    assert.doesNotMatch(markup, /row-section|row-subtotal|row-total|row-grandTotal|Gross margin|Totals include all accounts/);
    assert.match(markup, /1 matching account\. Only matching account rows are shown and exported/);
    const empty = renderToStaticMarkup(React.createElement(view.ReportView, { report, display: display({query:'Revenue'}) }));
    assert.match(empty, /No accounts match your search\./);
    assert.doesNotMatch(empty, /Financial totals remain|data-account=|row-grandTotal/);
    const restored = renderToStaticMarkup(React.createElement(view.ReportView, { report, display: display() }));
    assert.match(restored, /row-section/);
    assert.match(restored, /row-grandTotal/);
    assert.match(restored, /Gross margin/);
  }
  const report = {title:'Income Statement',columns:[],checks:[],lines:[...lines,line('Illinois Sales Tax Expense','account',1,{a:1})]};
  const derived = renderToStaticMarkup(React.createElement(view.ReportView,{report,display:display({query:'Illinois'})}));
  assert.match(derived,/Illinois Sales Tax Expense/);
  assert.match(derived,/1 matching account\./);
  assert.doesNotMatch(derived,/No accounts match/);
});

test('Summary hides a retained account query from controls and exports until Details is restored', () => {
  const state = display({ summary: true, query: '004.006' });
  const controls = () => renderToStaticMarkup(React.createElement(view.ReportDisplayControls, { display: state }));
  assert.doesNotMatch(controls(), /004\.006/);
  const summary = view.statementExport({ lines }, state);
  assert.deepEqual(summary.rows, lines);
  assert.doesNotMatch(summary.context, /Search|collapsed/);
  state.summary = false;
  assert.match(controls(), /004\.006/);
  assert.deepEqual(view.reportRows({ lines }, state).map(row => row.id), ['Returns']);
});

test('Summary leaves all groups visible without disclosure controls or inherited Details collapse state', () => {
  const report = { title: 'Income Statement (summary)', columns: [], checks: [], lines: [
    line('Operating expenses', 'section', 0),
    line('t-personnel', 'account', 1, {a: 25}),
    line('Total operating expenses', 'subtotal', 0, {a: 25}),
  ] };
  const summaryDisplay = display({ summary: true, collapsed: view.collapsibleIds(lines) });
  const markup = renderToStaticMarkup(React.createElement(view.ReportView, { report, display: summaryDisplay }));
  assert.doesNotMatch(markup, /row-toggle|row-caret/);
  assert.match(markup, /row-summary-group/);
  assert.deepEqual(view.reportRows(report, summaryDisplay), report.lines);
});

test('Collapse hides descendants but retains same-level financial totals', () => {
  assert.deepEqual([...view.collapsibleIds(lines)], ['Revenue','Operating expenses','Personnel']);
  assert.deepEqual(view.visibleLines(lines,new Set(['Revenue','Operating expenses'])).map(item=>item.id), ['Revenue','Revenue total','Operating expenses','Net income']);
  assert.equal(view.visibleLines(lines,new Set()).length, lines.length);
});

test('Report formatting shows cents, explicit zero, negative parentheses and missing values', () => {
  assert.equal(format.formatReportAmount(0), '$0.00');
  assert.equal(format.formatReportAmount(-0), '$0.00');
  assert.equal(format.formatReportAmount(0.72), '$0.72');
  assert.equal(format.formatReportAmount(-43.16), '($43.16)');
  assert.equal(format.formatReportAmount(12751.61), '$12,751.61');
  assert.equal(format.formatReportAmount(null), '-');
});

test('Report query failures offer a retry without exposing server error details', () => {
  const ReportError = load(path.join(root, 'app/(reports)/error.tsx')).default;
  const markup = renderToStaticMarkup(React.createElement(ReportError, { reset() {}, error: new Error('private server details') }));
  assert.match(markup, /role="alert"/);
  assert.match(markup, /Try again/);
  assert.ok(!markup.includes('private server details'));
});

test('Movement calculates cents accurately and handles zero and negative baselines', () => {
  assert.deepEqual(analytics.changeFromPrevious(0,0), {difference:0,percent:0});
  assert.deepEqual(analytics.changeFromPrevious(0.72,0), {difference:0.72,percent:null});
  const change = analytics.changeFromPrevious(-43.16,-87.45);
  assert.equal(change.difference,44.29);
  assert.ok(Math.abs(change.percent -44.29/87.45)<1e-12);
});

test('Signed/zero composition avoids misleading doughnuts', () => {
  assert.equal(analytics.compositionIsChartable([{value:300},{value:-20}]),false);
  assert.equal(analytics.compositionIsChartable([{value:0}]),false);
  assert.equal(analytics.compositionIsChartable([{value:300},{value:0}]),true);
  assert.equal(analytics.compositionIsChartable([]),false);
});

test('Sidebar renders signed funding and shares over 100% without clipping them into charts', () => {
  const data={kind:'balance',asOf:'Nov 3, 2026',headline:{label:'Total assets',value:26084},breakdown:[{label:'Working capital',value:100}],composition:{title:'Funding mix',items:[{label:'Liabilities',value:26214.61},{label:'Equity',value:-130.61}]},secondary:{label:'Cash',value:30000,share:30000/26084},movement:{comparisonLabel:'Compared with Sep 30, 2026',metrics:[{label:'Assets',value:26084,previous:0}],trendTitle:'Total assets',trend:[{label:'Nov 3, 2026',value:26084}]}};
  const html=renderToStaticMarkup(React.createElement(analytics.ReportAnalytics,{analytics:data}));
  assert.match(html,/Signed balances are shown below/);
  assert.match(html,/\(\$130\.61\)/);
  assert.match(html,/115\.0%/);
  assert.ok(!html.includes('class="analytics-donut"'));
  assert.ok(!html.includes('class="analytics-share-track"'));
  assert.match(html,/Working capital/);
  assert.doesNotMatch(html,/analytics-chart/);
  assert.match(html,/role="tablist"/);
  assert.match(html,/aria-selected="true"/);
  assert.match(html,/N\/A/);
});

test('Drill-down targets follow report order and name each account section', () => {
  const report = { title: 'Income Statement', entity: 'Chicago Brass', periodLabel: '2026', basis: 'Accrual',  columns: [{ key: 'a', label: 'A', kind: 'amount' }], lines, checks: [] };
  assert.deepEqual(view.drillTargets(report), [
    { code: '004.001', label: 'Zero', context: 'Income Statement · Revenue' },
    { code: '004.002', label: 'Unavailable', context: 'Income Statement · Revenue' },
    { code: '004.006', label: 'Returns', context: 'Income Statement · Revenue' },
    { code: '005.002', label: 'Salary', context: 'Income Statement · Personnel' },
  ]);
  const plain = renderToStaticMarkup(React.createElement(view.ReportView, { report, display: display() }));
  assert.doesNotMatch(plain, /drill-trigger/);
  const drill = renderToStaticMarkup(React.createElement(view.ReportView, { report, display: display(), drill: { mode: 'period', from: '2026-01-01', to: '2026-12-31' } }));
  assert.equal((drill.match(/class="drill-trigger"/g) || []).length, 4);
  assert.match(drill, /title="Open 005\.002 details"/);
  assert.doesNotMatch(drill, /role="dialog"/);
});


test('Statement shells keep header, exports and all controls visible before data resolves', () => {
  const pending = {data:undefined,pending:true,error:false,retry(){}};
  const cases = [
    [workspace.IncomeStatementWorkspace, { year: 2026, from: 1, to: 11, grain: 'month', summary: false }, 'Income Statement'],
    [workspace.BalanceSheetWorkspace, { asOf: '2026-11-05', grain: 'single', summary: false }, 'Balance Sheet'],
  ];
  for (const [Component, options, title] of cases) {
    const markup = renderToStaticMarkup(React.createElement(Component, { options, data: pending }));
    assert.match(markup, new RegExp(`>${title}</h1>`));
    assert.match(markup, /dashboard-control-bar filter-control-bar statement-control-bar/);
    assert.match(markup, /mobile-filter-toggle" aria-expanded="false" aria-controls="([^"]+)"[\s\S]*<div id="\1" class="dashboard-control-bar/);
    assert.ok(markup.includes('Consolidated · ' + (options.grain === 'single' ? 'As of' : 'Delivered · Monthly') + ' · Details'));
    if (title === 'Income Statement') {
      assert.match(markup, /Branch[\s\S]+aria-label="Basis"[\s\S]+aria-pressed="true"[^>]*>Delivered<[\s\S]+>Converted<[\s\S]+aria-label="View"/);
      assert.doesNotMatch(markup, />Original</);
      assert.match(renderToStaticMarkup(React.createElement(Component, { options, data: pending, canViewOriginal: true })), />Original</);
    } else assert.doesNotMatch(markup, /aria-label="Basis"/);
    assert.match(markup, /aria-label="View"/);
    assert.match(markup, /aria-label="Display"/);
    assert.match(markup, />Search accounts<\/label>/);
    assert.doesNotMatch(markup, /Show zero accounts|report-filter-menu|Expand all|Collapse all/);
    assert.match(markup, /class="btn btn-quiet control-reset"[^>]*>Reset<\/button>/);
    const dateLabel = title === 'Income Statement' ? '>Period<' : '>As of<';
    assert.ok(markup.indexOf(dateLabel) >= 0 && markup.indexOf(dateLabel) < markup.indexOf('aria-label="View"'));
    assert.ok(markup.indexOf('aria-label="View"') < markup.indexOf('aria-label="Display"'));
    assert.ok(markup.indexOf('>Search accounts<') < markup.indexOf(dateLabel));
    assert.ok(markup.indexOf('aria-label="Display"') < markup.indexOf('control-reset'));
    assert.match(markup, /disabled=""[^>]*>.*Export Excel/);
    assert.match(markup, /Loading report data/);
    assert.doesNotMatch(markup, /statement-toolbar|\$0\.00/);
  }
});

test('Statement column headings keep each period and year together in one header label', () => {
  const report = { title: 'Income Statement', entity: 'Chicago Brass', periodLabel: '2026', basis: 'Accrual',  columns: [{ key: 'a', label: 'Q1', sublabel: '2026', kind: 'amount' }], lines, checks: [] };
  const markup = renderToStaticMarkup(React.createElement(view.ReportView, { report, display: display() }));
  assert.match(markup, /<span class="col-head">Q1 <span class="col-sub">2026<\/span><\/span>/);
});

test('Display rows and exported rows use the same account filters and collapse state', () => {
  const report = { lines };
  assert.deepEqual(view.reportRows(report, display({ query: '004.006', collapsed:view.collapsibleIds(lines) })).map(line => line.id), ['Returns']);
  assert.deepEqual(view.reportRows(report, display({ query: 'Salary', collapsed:new Set(['Operating expenses','Personnel']) })).map(line => line.id), ['Salary']);
  assert.deepEqual(view.reportRows(report, display()), lines);
  const collapsed = view.reportRows(report, display({ collapsed: view.collapsibleIds(lines) }));
  assert.deepEqual(collapsed.map(line => line.id), ['Revenue', 'Revenue total', 'Operating expenses', 'Net income']);
  assert.equal(collapsed.at(-1).values.a, -37.34);
});

test('Searched statement rows open their drawer unless the row text is selected', () => {
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname,'ReportView.tsx'),'utf8'), {
    compilerOptions: {module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX},
  }).outputText;
  let selected = null, urlPatch, selection = null;
  const hooks = {...React,useMemo:fn=>fn(),useState:value=>[value,()=>{}]};
  const drawerUrl = {useDrawerUrl:()=>({params:new URLSearchParams(selected ? {detailAccount:selected} : {}),update:value=>{urlPatch=value;selected=value.detailAccount??null;}})};
  const module = {exports:{}};
  new Function('require','module','exports','window',code)(
    name=>name==='react'?hooks:name==='./useDrawerUrl'?drawerUrl:name.startsWith('@/')?load(path.join(root,name.slice(2))):name.startsWith('.')?load(path.join(__dirname,name)):require(name),
    module,module.exports,{getSelection:()=>selection},
  );
  const visit=(node,match)=>Array.isArray(node)?node.flatMap(item=>visit(item,match)):React.isValidElement(node)?[...(match(node)?[node]:[]),...visit(node.props.children,match)]:[];
  for (const [title,mode,from] of [['Income Statement','period','2026-01-01'],['Income Statement','period','2025-01-01'],['Balance Sheet','balance','2026-01-01']]) {
    selected=null;
    const range={mode,from,to:'2026-11-19',branch:'Chicago'};
    const render=()=>module.exports.ReportView({report:{title,lines,columns:[{key:'a',label:'2026'}],checks:[]},drill:range,display:display({query:'004.006'})});
    const first=render();
    const [row]=visit(first,node=>node.type==='tr'&&node.props['data-account']==='004.006');
    const [total]=visit(first,node=>node.type==='tr'&&node.props.className==='row-grandTotal');
    const [button]=visit(row,node=>node.type==='button'&&node.props['aria-haspopup']==='dialog');
    let focused=false;
    const event={target:{closest:()=>null},currentTarget:{querySelector:()=>({focus(){focused=true;}})}};
    assert.equal(total,undefined);
    row.props.onClick({...event,target:{closest:()=>button}});
    assert.equal(selected,null);
    selection = { toString: () => 'selected amount', containsNode: node => node === event.currentTarget };
    row.props.onClick(event);
    assert.equal(selected,null);
    selection = { toString: () => 'selected text outside this row', containsNode: () => false };
    row.props.onClick(event);
    assert.equal(focused,true);
    if (mode === 'period') assert.equal(urlPatch.toYear, from.startsWith('2025') ? '2026' : null);
    const [opened]=visit(render(),node=>node.type===drawer.AccountDrawer);
    assert.equal(opened.props.target.code,'004.006');
    assert.deepEqual(opened.props.range,range);
    opened.props.onClose();
    button.props.onClick();
    assert.equal(selected,'004.006');
  }
});

test('Account sidebar preserves whole-period context, fixed columns and full filtered exports while loading incrementally', async () => {
  const source = fs.readFileSync(path.join(__dirname, 'AccountDrawer.tsx'), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  for (const mode of ['period', 'balance']) for (const truncated of [false, true]) for (const parties of ['both', 'client', 'vendor', 'none']) {
    const range = { mode, from: '2026-01-01', to: '2026-01-31' };
    const original = { id: 'line', date: '2026-01-09', entry: 8680, lineNo: 1, offsetCode: '211.100', offsetName: 'Payable', offsetSplit: false, debit: 100, credit: 0,
      auditLink: 'https://airtable.com/source', clientNames: ['both', 'client'].includes(parties) ? ['Example Client With a Longer Name'] : [],
      vendorNames: ['both', 'vendor'].includes(parties) ? ['Example Vendor With a Longer Name'] : [], referenceNumber: parties === 'none' ? null : 'INV.42',
      sourceRecordName: 'Example source record with an unusually long display name' };
    const context = { data: { ...range, account: { code: '112.100', name: 'Bank', normalBalance: 'debit' }, debit: 10000, credit: 0,
      opening: mode === 'balance' ? 200 : null, previous: null }, pending: false, error: false, retry() {} };
    let filters = { ...emptySidebarFilters }, exportArgs;
    const list = { ...pendingSidebar, records: [original], total: truncated ? 1005 : 1, next: truncated ? 'next-cursor' : null, summary: { debit: 10000, credit: 0 }, pending: false };
    const hooks = { ...React, memo: component => component, useRef: initial => ({ current: initial }), useId: () => 'test', useState: initial => [initial, () => {}] };
    const module = { exports: {} };
    new Function('require', 'module', 'exports', code)(specifier => specifier === 'react' ? hooks
      : specifier === './ReportData' ? { useReportQuery: () => context }
      : specifier === './useSidebarRecords' ? { useSidebarFilters: () => ({ filters, setFilters() {}, filtered: Object.entries(filters).some(([key, value]) => value !== emptySidebarFilters[key]) }), useSidebarRecords: () => list }
      : specifier === '@/lib/reports/export-excel' ? { downloadTableExcel: (...args) => { exportArgs = args; } }
      : specifier.startsWith('@/') ? load(path.join(root, specifier.slice(2))) : specifier.startsWith('.') ? load(path.join(__dirname, specifier)) : require(specifier), module, module.exports);
    const render = () => module.exports.AccountDrawer({ target: { code: '112.100', label: 'Bank' }, range, onClose() {}, onSelect() {} });
    const tree = render(), markup = renderToStaticMarkup(tree);
    assert.doesNotMatch(markup, /Full selected period/);
    assert.match(markup, /\$100\.00/);
    if (mode === 'balance') assert.match(markup, /\$102\.00/, 'book closing balance is not reduced to the loaded page');
    assert.equal((markup.match(/class="metric-info"/g) || []).length, 4);
    assert.equal((markup.match(/role="tooltip"/g) || []).length, 4);
    assert.doesNotMatch(markup, /Clear filters/);
    assert.equal((markup.match(/class="column-grip"/g) || []).length, 9);
    assert.match(markup.replace(/<span class="column-grip"[^>]*><\/span>/g, ''), /Entry #<\/th><th[^>]*>Source record name<\/th><th[^>]*>Debit<\/th><th[^>]*>Credit<\/th><th[^>]*>Client<\/th><th[^>]*>Vendor<\/th>/);
    assert.match(markup, /<colgroup>.*drill-col-entry.*drill-col-source.*drill-col-standard.*drill-col-party.*drill-col-standard.*drill-col-audit.*<\/colgroup>/);
    const row = /<tbody>(.*?)<\/tbody>/.exec(markup)[1];
    assert.equal((row.match(/<td(?:\s|>)/g) || []).length, 9, 'missing party/reference values retain their fixed columns');
    assert.equal(row.includes('Example Client With a Longer Name'), original.clientNames.length > 0);
    assert.equal(row.includes('Example Vendor With a Longer Name'), original.vendorNames.length > 0);
    assert.equal(row.includes('INV.42'), original.referenceNumber !== null);
    assert.match(markup, /href="\/general-ledger\?from=2026-01-09&amp;to=2026-01-09&amp;entry=8680"[^>]*>008680<\/a>/);
    assert.match(markup, /class="drill-audit"><a[^>]+href="https:\/\/airtable\.com\/source"[^>]+aria-label="Open the source record for entry 8680"/);
    assert.match(markup, new RegExp(truncated ? '1 shown · 1 loaded · 1,005 matching records' : '1 shown · 1 loaded · 1 matching records'));
    if (truncated) assert.match(markup, /Load more records/);
    assert.doesNotMatch(markup, /Line counts use|Footer totals cover/);
    const scroll = React.Children.toArray(tree.props.children).find(child => child.props?.className === 'drill-activity-scroll');
    const children = React.Children.toArray(scroll.props.children);
    const controls = children.find(child => child.type?.name === 'SidebarRecordFilters');
    assert.equal(controls.props.showOffset, true);
    assert.equal(children[0].props['aria-label'], 'Full account period summary');

    filters = { ...emptySidebarFilters, side: 'credit' };
    const credit = { ...original, id: 'credit-visible', entryRelation: 'Adjustment to 008679', debit: 0, credit: 100 };
    const outside = { ...credit, id: 'outside-loaded-page', entry: 2, credit: 731 };
    const exported = truncated ? [credit, outside] : [credit];
    Object.assign(list, { records: [credit], total: exported.length, summary: { debit: 0, credit: truncated ? 831 : 100 }, exportAll: async () => exported });
    const selected = render(), selectedMarkup = renderToStaticMarkup(selected);
    assert.match(selectedMarkup, /title="Adjustment to 008679"[^>]*>008680<\/a>/);
    assert.match(selectedMarkup, /<span class="drill-copy">Example source record with an unusually long display name<\/span>/);
    assert.doesNotMatch(selectedMarkup, /Matching record summary|Matching credits/);
    assert.match(selectedMarkup, /\$1\.00/);
    if (mode === 'balance') assert.match(selectedMarkup, /Current balance/);
    else assert.match(selectedMarkup, /Posted lines/);
    assert.match(selectedMarkup, /\$100\.00/, 'whole-period context stays independent of sidebar filters');
    if (mode === 'balance') assert.match(selectedMarkup, /\$102\.00/);
    const header = React.Children.toArray(selected.props.children).find(child => child.type?.name === 'DrawerHeader');
    const originalWindow = global.window;
    global.window = { location: { origin: 'https://finance.example.test' } };
    try { await React.Children.toArray(header.props.children).find(child => child.type?.name === 'DrawerExportButton').props.onClick(); }
    finally { global.window = originalWindow; }
    assert.match(exportArgs[1].join(' '), /Side - credit/);
    assert.equal(exportArgs[3][0][10], 'Adjustment to 008679');
    assert.equal(exportArgs[3][0][1], original.sourceRecordName);
    assert.deepEqual(exportArgs[3].map(row => row[3]), truncated ? [1, 7.31] : [1], 'export walks all filtered matches beyond the loaded page');
    assert.deepEqual(exportArgs[4], [['Total', null, 0, truncated ? 8.31 : 1]]);
    assert(exportArgs[3].every(row => row[8] === 'https://airtable.com/source'));
    assert(exportArgs[3].every(row => row[9].startsWith('https://finance.example.test/general-ledger?')));
    filters = { ...emptySidebarFilters, query: 'No matching record' };
    Object.assign(list, { records: [], total: 0, next: null, summary: { debit: 0, credit: 0 } });
    const emptyMarkup = renderToStaticMarkup(render());
    assert.match(emptyMarkup, /No matching entries/);
    assert.doesNotMatch(emptyMarkup, /0 matching records/);
  }
  const css = fs.readFileSync(path.join(__dirname, 'account-drawer.css'), 'utf8');
  const shared = fs.readFileSync(path.join(__dirname, 'sidebar-records.css'), 'utf8');
  assert.match(css, /\.drill-activity-scroll\s*\{[^}]*overflow:\s*hidden auto/);
  assert.doesNotMatch(css, /\.drill-lines\s*\{[^}]*overflow-x:\s*auto/);
  assert.match(shared, /\.sidebar-record-filter-root\s*\{[^}]*position:\s*sticky/);
  assert.match(shared, /top:\s*var\(--sidebar-filter-height,\s*0px\)/);
});

test('PDF printing hides the fixed skip link and compacts wide financial tables', () => {
  const layout = fs.readFileSync(path.join(root, 'app/(reports)/layout.tsx'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'app/globals.css'), 'utf8');
  assert.match(layout, /className="report-skip-link no-print"/);
  assert.match(css, /\.no-print[^}]*display:\s*none\s*!important/);
  assert.match(css, /@media print\s*\{[\s\S]*?\.report-page \.fin-table th, \.report-page \.fin-table td \{ padding: 3px 4px;/);
});

test('statement downloads share the selected rows and disclose hidden accounts', () => {
  const report = { lines };
  const filtered = view.statementExport(report, display({ viewLabel: 'Monthly', query: '004.006' }));
  assert.deepEqual(filtered.rows.map(row => row.id), ['Returns']);
  assert.match(filtered.context, /Monthly · Details.*004.006.*totals hidden/);
  const collapsed = view.statementExport(report, display({ viewLabel: 'Quarterly', collapsed: new Set(['Revenue']) }));
  assert.match(collapsed.context, /Quarterly · Details.*Totals include hidden accounts/);
  assert.ok(!collapsed.rows.some(row => row.id === 'Returns'));
  assert.ok(collapsed.rows.some(row => row.id === 'Net income'));
});

test('PDF repeats account and date bands for wide reports and supports empty results', () => {
  const { reportPdf } = load(path.join(root, 'lib/reports/export-pdf.ts'));
  const columns = Array.from({length: 25}, (_, i) => ({key: String(i), label: 'Month ' + i, kind:'amount'}));
  const report = {title:'Income Statement', entity:'Chicago Brass Inc.', periodLabel:'2025 to 2026', columns, checks:[], lines};
  const pdf = reportPdf(report, lines, 'Monthly · Details');
  assert.ok(pdf.getNumberOfPages() > 1);
  assert.ok(pdf.output().startsWith('%PDF-'));
  const empty = reportPdf({...report, columns: columns.slice(0,1)}, [], 'No matches');
  assert.equal(empty.getNumberOfPages(), 1);
});

test('committed memo opens its own details alongside a real ledger account', () => {
  const memo = { ...line('committed-memo','account',2,{a:10}), label:'131.100 Inventory - Committed', commitment:{asOf:'2026-12-16',cents:1000} };
  const report = {title:'Balance Sheet',columns:[{key:'a',label:'Dec 2026',kind:'amount'}],lines:[line('131.100','account',2,{a:5},'131.100'),memo],checks:[]};
  const markup = renderToStaticMarkup(React.createElement(view.ReportView, {report,display:display(),drill:{mode:'balance',from:'2026-01-01',to:'2026-12-17'}}));
  assert.match(markup,/View contributing purchase orders/);
  assert.match(markup,/Open 131.100 details/);
  assert.deepEqual(view.drillTargets(report).map(target=>target.code),['131.100','committed-memo']);
});

test('inventory sidebar navigation follows the statement through commitments and all posted accounts', () => {
  const accounts = view.drillTargets({title:'Balance Sheet', lines:[
    {...line('committed-memo','account',3), label:'131.100 Inventory - Committed', commitment:{asOf:'2026-12-16', cents:1000}},
    ...['131.200', '131.300', '131.400'].map(code => line(code, 'account', 3, {}, code)),
  ]});
  const navigation = code => renderToStaticMarkup(React.createElement(drawer.AccountNavigation, { accounts, code, onSelect() {} }));
  assert.match(navigation('committed-memo'), /Next account: 131.200/);
  assert.match(navigation('131.200'), /Previous account: 131.100 Inventory - Committed/);
  assert.match(navigation('131.200'), /Next account: 131.300/);
  assert.match(navigation('131.300'), /Next account: 131.400/);
});

test('Income basis deep links respect the Original permission and 2026 range', () => {
  const hooks = load(path.join(__dirname, 'useDrawerUrl.ts'));
  const previous = hooks.useDrawerUrl;
  const render = (basis, canViewOriginal, year = 2026) => {
    hooks.useDrawerUrl = () => ({ params: new URLSearchParams({ basis }), update() {} });
    return renderToStaticMarkup(React.createElement(workspace.IncomeStatementWorkspace, {
      options: { year, from: 1, to: 12, grain: 'month', summary: false },
      data: { pending: true, retry() {} }, canViewOriginal,
    }));
  };
  try {
    assert.match(render('original', false), /aria-pressed="true"[^>]*>Delivered</);
    assert.match(render('original', true), /aria-pressed="true"[^>]*>Original</);
    for (const allowed of [true, false]) assert.match(render('converted', allowed), /aria-pressed="true"[^>]*>Converted</);
    assert.doesNotMatch(render('original', false, 2025), />Original</);
  } finally {
    hooks.useDrawerUrl = previous;
  }
});
