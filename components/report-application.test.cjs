const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const React=require('react');
const root=path.resolve(__dirname,'..');

function appHarness(){
  let pathname='/income-statement',search=new URLSearchParams('year=2026&from=1&to=3');
  const calls=[],pending={data:undefined,pending:true,error:false,retry(){}};
  const Income=()=>null,Balance=()=>null,Trial=()=>null,Ledger=()=>null,Rules=()=>null,Progress=()=>null,Periods=()=>null,Reconciliation=()=>null,Discrepancy=()=>null;
  const mocks={
    react:{...React,useEffect(){},useRef:current=>({current})},
    'next/navigation':{useSearchParams:()=>search},
    './ReportNavigation':{useReportPath:()=>pathname},
    './ReportData':{useReportRead:()=>async url=>{calls.push(url);},useReportQuery:url=>{calls.push(url);return pending;}},
    './StatementWorkspace':{IncomeStatementWorkspace:Income,BalanceSheetWorkspace:Balance},
    './LedgerWorkspaces':{TrialBalanceWorkspace:Trial,GeneralLedgerWorkspace:Ledger,PostingRulesWorkspace:Rules},
    './MaintenanceMonitoring':{MaintenanceMonitoring:Progress},
    './PeriodManagement':{PeriodManagement:Periods},
    './ReconciliationWorkspace':{ReconciliationWorkspace:Reconciliation},
    './DiscrepancyReport':{DiscrepancyReport:Discrepancy},
    './ExpenseIssues':{ExpenseIssues:()=>null},
  };
  const cache=new Map();
  function load(file){
    if(!path.extname(file))file+=fs.existsSync(file+'.tsx')?'.tsx':'.ts';
    if(cache.has(file))return cache.get(file);
    const module={exports:{}};
    const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
    new Function('require','module','exports',code)(name=>mocks[name]??(name.startsWith('@/')?load(path.join(root,name.slice(2))):name.startsWith('.')?load(path.resolve(path.dirname(file),name)):require(name)),module,module.exports);
    cache.set(file,module.exports);return module.exports;
  }
  const App=load(path.join(__dirname,'ReportApplication.tsx')).ReportApplication;
  const useDrawerUrl=load(path.join(__dirname,'useDrawerUrl.ts')).useDrawerUrl;
  const NavLinks=load(path.join(__dirname,'NavLinks.tsx')).NavLinks;
  return {calls,NavLinks,useDrawerUrl,Income,Balance,Trial,Ledger,Rules,Progress,Periods,Reconciliation,Discrepancy,render(route,params=''){
    pathname=route;search=new URLSearchParams(params);
    const shell=App({children:'account page'});
    return typeof shell==='string'?{shell}: {shell,workspace:shell.type(shell.props)};
  }};
}

test('Each destination gets its own immediate shell without waiting for financial data',()=>{
  const ui=appHarness();
  const income=ui.render('/income-statement','year=2026&from=1&to=3');
  assert.equal(income.workspace.type,ui.Income);
  assert.equal(income.workspace.props.data.pending,true);
  assert.equal(income.workspace.props.data.data,undefined);
  const balance=ui.render('/balance-sheet','asof=2026-11-05');
  assert.equal(balance.workspace.type,ui.Balance);
  assert.notEqual(balance.shell.key,income.shell.key,'different pages reset their local filter state');
  assert.equal(balance.workspace.props.options.asOf,'2026-11-05');
  const ledger=ui.render('/general-ledger','from=2026-01-01&to=2026-11-05&q=bank&page=2');
  assert.equal(ledger.workspace.type,ui.Ledger);
  assert.equal(ledger.workspace.props.options.page,2);
  assert.equal(ledger.workspace.props.accountData.pending,true);
  assert.match(ui.calls.at(-1),/report=ledger-context&/);
  assert.equal(ledger.workspace.props.categoryData.pending,true);
  assert.equal(ui.render('/trial-balance','to=2026-11-05').workspace.type,ui.Trial);
  assert.equal(ui.render('/t-chart').workspace.type,ui.Rules);
  const count=ui.calls.length;
  assert.equal(ui.render('/account').shell,'account page');
  assert.equal(ui.calls.length,count,'non-report pages do not request financial data');
});

test('Maintenance and Periods render their destination workspace before server navigation finishes',()=>{
  const ui=appHarness();
  assert.equal(ui.render('/progress').shell.type,ui.Progress);
  assert.equal(ui.render('/progress','tab=discrepancy&period=all').shell.type,ui.Discrepancy);
  assert.equal(ui.render('/periods').shell.type,ui.Periods);
  assert.equal(ui.render('/reconciliation').shell.type,ui.Reconciliation);
  assert.equal(ui.calls.length,0,'self-fetching workspaces own their requests');
});

test('Display changes share one financial request key and metadata is only requested for Ledger',()=>{
  const ui=appHarness();
  ui.render('/income-statement','year=2026&from=1&to=3&grain=month');
  const request=ui.calls.at(-2);
  ui.render('/income-statement','year=2026&from=1&to=3&grain=quarter&layout=summary');
  assert.equal(ui.calls.at(-2),request);
  assert.equal(ui.calls.at(-1),null);
});

test('Ledger totals and choices share one request independently of rows and reuse it across pages',()=>{
  const ui=appHarness();
  const first=ui.render('/general-ledger','from=2026-01-01&to=2026-12-31&type=asset&category=PAY-01&min=0&page=1');
  const calls=ui.calls.slice(-2);
  assert.equal(first.workspace.props.countData.pending,true);
  assert.match(calls[0],/report=ledger&/);assert.match(calls[1],/report=ledger-context&/);assert.ok(!calls[1].includes('page='));
  ui.render('/general-ledger','from=2026-01-01&to=2026-12-31&type=asset&category=PAY-01&min=0&page=2');
  assert.equal(ui.calls.at(-1),calls[1]);
  ui.render('/general-ledger','from=2026-01-01&to=2026-12-31&type=expense&page=2');
  assert.notEqual(ui.calls.at(-1),calls[1]);
});

test('Exact journal deep links reach the drawer without becoming a fuzzy Ledger query',()=>{
  const ui=appHarness(),ledger=ui.render('/general-ledger','from=2026-11-17&to=2026-11-17&entry=93');
  assert.equal(ledger.workspace.type,ui.Ledger);assert.equal(ledger.workspace.props.entryNumber,93);
  assert.equal(ledger.workspace.props.options.query,'');
  assert(ui.calls.filter(Boolean).every(url=>!url.includes('entry=93')&&!url.includes('q=93')),'entry selection cannot pollute table/cache filters');
});

test('Drawer URLs add a history entry, retain report filters and clear detail context independently',()=>{
  const old=global.window, calls=[];
  const location=new URL('https://finance.example/balance-sheet?asof=2026-12-01&branch=Chicago');
  const change=(method,href)=>{calls.push(method);location.href=new URL(href,location).href;};
  global.window={location,history:{pushState:(_state,_title,href)=>change('push',href),replaceState:(_state,_title,href)=>change('replace',href)}};
  try {
    const {update}=appHarness().useDrawerUrl();
    update({detailAccount:'221.100'});
    assert.equal(location.searchParams.get('detailAccount'),'221.100');
    update({detailSide:'credit'},true);
    assert.equal(location.searchParams.get('detailSide'),'credit');
    update({detailAccount:null,detailSide:null},true);
    assert.equal(location.search,'?asof=2026-12-01&branch=Chicago');
    assert.deepEqual(calls,['push','replace','replace']);
  } finally {global.window=old;}
});

test('Maintenance navigation follows report access and marks the active destination', () => {
  const ui=appHarness();
  ui.render('/progress');
  const links=allowed=>React.Children.toArray(ui.NavLinks({maintenance:true,canViewMaintenance:allowed}).props.children);
  assert.equal(links(false).some(link=>link.props.href==='/progress'),false);
  assert.equal(links(true).find(link=>link.props.href==='/progress').props['aria-current'],'page');
});

test('Navigation warms only the intended destination using its normal report keys',()=>{
  const old=global.window;
  let callback;
  global.window={setTimeout:fn=>{callback=fn;return 1;},clearTimeout:()=>{callback=null;}};
  try {
    const ui=appHarness();
    const links=React.Children.toArray(ui.NavLinks({}).props.children);
    const ledger=links.find(link=>link.props.href==='/general-ledger').props;
    ledger.onPointerEnter({pointerType:'mouse'});
    assert.deepEqual(ui.calls,[]);
    ledger.onPointerLeave();
    assert.equal(callback,null);
    ledger.onPointerEnter({pointerType:'mouse'});
    callback();
    const warmed=ui.calls.splice(0);
    assert.equal(warmed.length,2);
    ui.render('/general-ledger');
    assert.deepEqual(warmed,ui.calls.filter(Boolean));
  } finally {global.window=old;}
});
