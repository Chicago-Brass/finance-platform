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
load(path.join(__dirname, 'ReportNavigation.tsx')).useReportNavigate = () => () => {};
const workspace = load(path.join(__dirname, 'StatementWorkspace.tsx'));
const display = patch => ({ query: '', hideZero: false, collapsed: new Set(), setQuery() {}, setHideZero() {}, setCollapsed() {}, ...patch });
const format = load(path.join(root, 'lib/format.ts'));
const line = (id, kind, depth, values = {}, accountCode) => ({ id, label: id, kind, depth, values, accountCode });
const lines = [
  line('Revenue', 'section', 0), line('Zero', 'account', 1, {a:0,b:0}, '004.001'),
  line('Unavailable', 'account', 1, {a:null,b:null}, '004.002'), line('Returns', 'account', 1, {a:-12.34,b:0}, '004.006'),
  line('Revenue total', 'subtotal', 0, {a:-12.34,b:0}), line('Operating expenses', 'section', 0),
  line('Personnel', 'section', 1), line('Salary', 'account', 2, {a:25,b:30}, '005.002'),
  line('Personnel total', 'subtotal', 1, {a:25,b:30}), line('Net income', 'grandTotal', 0, {a:-37.34,b:-30}),
];

test('Account drawer opens its header immediately with separate loading areas and no false zero amounts', () => {
  const markup = renderToStaticMarkup(React.createElement(drawer.AccountDrawer, {
    target: { code: '112.100', label: 'Operating bank' }, range: { mode: 'period', from: '2026-01-01', to: '2026-11-05' },
    cache: new Map(), onSelect: () => {}, onClose: () => {},
  }));
  assert.match(markup, /Operating bank/);
  assert.match(markup, /Loading account totals/);
  assert.match(markup, /Loading ledger lines/);
  assert.match(markup, /aria-label="Account summary"[^>]*aria-busy="true"/);
  assert.doesNotMatch(markup, /No posted lines|\$0\.00/);
});

test('Account filters preserve derived totals, missing values and nonzero periods', () => {
  const filtered = view.filterReportLines(lines, '', true);
  assert.ok(!filtered.some(item => item.id === 'Zero'));
  assert.ok(filtered.some(item => item.id === 'Unavailable'));
  assert.ok(filtered.some(item => item.id === 'Returns'));
  assert.equal(filtered.at(-1), lines.at(-1));
  assert.deepEqual(filtered.at(-1).values, {a:-37.34,b:-30});
  const codeMatch = view.filterReportLines(lines, ' 004.006 ', false);
  assert.deepEqual(codeMatch.filter(item => item.accountCode).map(item => item.id), ['Returns']);
  assert.ok(codeMatch.some(item => item.id === 'Revenue total'));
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
  const data={kind:'balance',asOf:'Nov 3, 2026',headline:{label:'Total assets',value:26084},composition:{title:'Funding mix',items:[{label:'Liabilities',value:26214.61},{label:'Equity',value:-130.61}]},secondary:{label:'Cash',value:30000,share:30000/26084},movement:{comparisonLabel:'Compared with Sep 30, 2026',metrics:[{label:'Assets',value:26084,previous:0}],trendTitle:'Total assets',trend:[{label:'Nov 3, 2026',value:26084}]}};
  const html=renderToStaticMarkup(React.createElement(analytics.ReportAnalytics,{analytics:data}));
  assert.match(html,/Signed balances are shown below/);
  assert.match(html,/\(\$130\.61\)/);
  assert.match(html,/115\.0%/);
  assert.ok(!html.includes('class="analytics-donut"'));
  assert.ok(!html.includes('class="analytics-share-track"'));
  assert.match(html,/One period in this view/);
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
    assert.match(markup, /aria-label="View"/);
    assert.match(markup, /aria-label="Display"/);
    assert.match(markup, />Search accounts<\/label>/);
    assert.match(markup, /Show zero accounts/);
    assert.doesNotMatch(markup, />Options<\/span>|>More</);
    assert.match(markup, /<summary class="btn btn-quiet">Filters/);
    assert.match(markup, /Expand all/);
    assert.match(markup, /Collapse all/);
    assert.match(markup, /class="btn btn-quiet control-reset"[^>]*>Reset filters<\/button>/);
    const dateLabel = title === 'Income Statement' ? '>Period<' : '>As of<';
    assert.ok(markup.indexOf(dateLabel) >= 0 && markup.indexOf(dateLabel) < markup.indexOf('aria-label="View"'));
    assert.ok(markup.indexOf('aria-label="View"') < markup.indexOf('aria-label="Display"'));
    assert.ok(markup.indexOf('>Search accounts<') < markup.indexOf(dateLabel));
    assert.ok(markup.indexOf('report-filter-menu') < markup.indexOf('control-reset'));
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
  assert.deepEqual(view.reportRows(report, display({ query: '004.006' })).filter(line => line.accountCode).map(line => line.id), ['Returns']);
  const collapsed = view.reportRows(report, display({ collapsed: 'all' }));
  assert.deepEqual(collapsed.map(line => line.id), ['Revenue', 'Revenue total', 'Operating expenses', 'Net income']);
  assert.equal(collapsed.at(-1).values.a, -37.34);
});

test('Statement account rows open their drawer from amount cells and keep the account button', () => {
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname,'ReportView.tsx'),'utf8'), {
    compilerOptions: {module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX},
  }).outputText;
  let selected = null;
  const hooks = {...React,useMemo:fn=>fn()};
  const drawerUrl = {useDrawerUrl:()=>({params:new URLSearchParams(selected ? {detailAccount:selected} : {}),update:value=>{selected=value.detailAccount??null;}})};
  const module = {exports:{}};
  new Function('require','module','exports','window',code)(
    name=>name==='react'?hooks:name==='./useDrawerUrl'?drawerUrl:name.startsWith('@/')?load(path.join(root,name.slice(2))):name.startsWith('.')?load(path.join(__dirname,name)):require(name),
    module,module.exports,{getSelection:()=>null},
  );
  const visit=(node,match)=>Array.isArray(node)?node.flatMap(item=>visit(item,match)):React.isValidElement(node)?[...(match(node)?[node]:[]),...visit(node.props.children,match)]:[];
  for (const [title,mode] of [['Income Statement','period'],['Balance Sheet','balance']]) {
    selected=null;
    const range={mode,from:'2026-01-01',to:'2026-11-19',branch:'Chicago'};
    const render=()=>module.exports.ReportView({report:{title,lines,columns:[{key:'a',label:'2026'}],checks:[]},drill:range,display:display()});
    const first=render();
    const [row]=visit(first,node=>node.type==='tr'&&node.props['data-account']==='004.006');
    const [total]=visit(first,node=>node.type==='tr'&&node.props.className==='row-grandTotal');
    const [button]=visit(row,node=>node.type==='button'&&node.props['aria-haspopup']==='dialog');
    let focused=false;
    const event={target:{closest:()=>null},currentTarget:{querySelector:()=>({focus(){focused=true;}})}};
    assert.equal(total.props.onClick,undefined);
    row.props.onClick({...event,target:{closest:()=>button}});
    assert.equal(selected,null);
    row.props.onClick(event);
    assert.equal(focused,true);
    const [opened]=visit(render(),node=>node.type===drawer.AccountDrawer);
    assert.equal(opened.props.target.code,'004.006');
    assert.deepEqual(opened.props.range,range);
    opened.props.onClose();
    button.props.onClick();
    assert.equal(selected,'004.006');
  }
});

test('Account cards scroll with the table and capped counts are disclosed', async () => {
  const source = fs.readFileSync(path.join(__dirname, 'AccountDrawer.tsx'), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const texts = node => !React.isValidElement(node) ? typeof node === 'string' || typeof node === 'number' ? String(node) : '' : React.Children.toArray(node.props.children).map(texts).join('');
  for (const mode of ['period', 'balance']) for (const truncated of [false, true]) for (const parties of ['both', 'client', 'vendor', 'none']) {
    const cache = new Map(), range = { mode, from: '2026-01-01', to: '2026-01-31' };
    const lines = [{ id: 'line', date: '2026-01-09', entry: 8680, lineNo: 1, offsetCode: '211.100', offsetName: 'Payable', offsetSplit: false, debit: 100, credit: 0, auditLink: 'https://airtable.com/source', clientNames: ['both', 'client'].includes(parties) ? ['Example Client With a Longer Name'] : [], vendorNames: ['both', 'vendor'].includes(parties) ? ['Example Vendor With a Longer Name'] : [], referenceNumber: parties === 'none' ? null : 'INV.42', sourceRecordName: 'Example source record with an unusually long display name' }];
    const loaded = { key: `112.100|${mode}|${range.from}|${range.to}|0`, cache, lines: { lines, truncated }, summary: { ...range, account: { code: '112.100', name: 'Bank', normalBalance: 'debit' }, debit: truncated ? 10000 : 100, credit: 0, opening: mode === 'balance' ? 200 : null, previous: null } };
    let stateIndex = 0, exportArgs, drawerParams = "";
    const hooks = { ...React, useRef: () => ({ current: null }), useId: () => 'test', useEffect() {}, useMemo: fn => fn(), useState: initial => [stateIndex++ === 0 ? loaded : initial, () => {}] };
    const module = { exports: {} };
    new Function('require', 'module', 'exports', code)(specifier => specifier === 'react' ? hooks : specifier === '@/lib/reports/account-activity-client' ? { readAccountActivityExport: async () => [...lines, { ...lines[0], id: 'outside-display-limit', entry: 2, debit: 0, credit: 731 }] } : specifier === './useDrawerUrl' ? {useDrawerUrl:()=>({params:new URLSearchParams(drawerParams),update(){}})} : specifier === '@/lib/reports/export-excel' ? {downloadTableExcel:(...args)=>{exportArgs=args;}} : specifier.startsWith('@/') ? load(path.join(root, specifier.slice(2))) : specifier.startsWith('.') ? load(path.join(__dirname, specifier)) : require(specifier), module, module.exports);
    const render = () => {
      stateIndex = 0;
      return module.exports.AccountDrawer({ target: { code: '112.100', label: 'Bank' }, range, cache, onClose() {}, onSelect() {} });
    };
    drawerParams = "detailSide=credit";
    const header = React.Children.toArray(render().props.children).find(child => child.type === 'header');
    const originalWindow = global.window;
    global.window = { location: { origin: 'https://finance.example.test' } };
    try { await React.Children.toArray(header.props.children).find(child => child.type?.name === 'DrawerExportButton').props.onClick(); }
    finally { global.window = originalWindow; }
    assert.match(exportArgs[1].join(' '), /Side - credit/);
    assert.deepEqual(exportArgs[3].map(row => row[3]), truncated ? [7.31] : [], 'export applies the credits filter even beyond the drawer limit');
    assert.deepEqual(exportArgs[4], [['Total', null, 0, truncated ? 7.31 : 0]]);
    drawerParams = "";
    const tree = render();
    const text = texts(tree);
    assert.match(text, /Entry #Source record nameDebitCreditClientVendorRef\. #DateAudit/);
    assert.ok(text.includes('8680' + lines[0].sourceRecordName + '$1.00-' + lines[0].clientNames.join(', ') + lines[0].vendorNames.join(', ') + (lines[0].referenceNumber ?? '') + 'Jan 9, 2026'));
    assert.doesNotMatch(text, /Open in General Ledger|Footer totals/);
    const scroll = React.Children.toArray(tree.props.children).find(child => child.props?.className === 'drill-activity-scroll');
    const scrollChildren = React.Children.toArray(scroll.props.children);
    assert.ok(scrollChildren.some(child => child.props?.className === 'drill-filters'));
    const markup = renderToStaticMarkup(tree);
    assert.match(markup, /href="\/general-ledger\?from=2026-01-09&amp;to=2026-01-09&amp;entry=8680"[^>]*>008680<\/a>/);
    assert.match(markup, /<colgroup>.*drill-col-entry.*drill-col-source.*drill-col-standard.*drill-col-party.*drill-col-standard.*drill-col-audit.*<\/colgroup>/);
    assert.match(markup, /class="drill-audit"><a[^>]+href="https:\/\/airtable\.com\/source"[^>]+aria-label="Open the source record for entry 8680"/);
    if (truncated) {
      assert.match(text, /Line counts use the first 1 lines. Summary amounts include all posted lines./);
      assert.match(texts(scrollChildren.find(child => child.props?.className === 'drill-analytics')), /Line counts use/);
      assert.doesNotMatch(text, /Totals above include every line|Lines tie to the trial balance/);
    } else {
      assert.doesNotMatch(text, /Line counts use|Footer totals cover/);
    }
  }
  const css = fs.readFileSync(path.join(__dirname, 'account-drawer.css'), 'utf8');
  assert.match(css, /\.drill-activity-scroll\s*\{[^}]*overflow:\s*auto/);
  assert.match(css, /\.filter-control-bar\.drill-filters\s*\{[^}]*position:\s*sticky/);
  assert.match(css, /\.drill-table th\s*\{[^}]*top:\s*var\(--drill-filter-height\)/);
});

test('PDF printing hides the fixed skip link and compacts wide financial tables', () => {
  const layout = fs.readFileSync(path.join(root, 'app/(reports)/layout.tsx'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'app/globals.css'), 'utf8');
  assert.match(layout, /className="report-skip-link no-print"/);
  assert.match(css, /\.no-print[^}]*display:\s*none\s*!important/);
  assert.match(css, /@media print\s*\{[\s\S]*?\.report-page \.fin-table th, \.report-page \.fin-table td \{ padding: 3px 4px;/);
});
