const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const root = path.resolve(__dirname, '../..');

function setup() {
  const calls = [], waiting = [];
  let status = 200;
  const handler = async request => {
    calls.push(new URL(request.url).pathname + new URL(request.url).search);
    await new Promise(resolve => waiting.push(resolve));
    return Response.json({ amount: 0 }, { status });
  };
  function load(file) {
    const module = { exports: {} };
    const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    new Function('require', 'module', 'exports', source)(name => name.includes('/api/') ? { GET: handler }
      : name === '@/lib/dates' ? { todayChicago: () => '2026-12-03' }
      : name.startsWith('@/') ? load(path.join(root, name.slice(2) + '.ts'))
      : name.startsWith('.') ? load(path.resolve(path.dirname(file), name + '.ts')) : require(name), module, module.exports);
    return module.exports;
  }
  return { start: load(path.join(__dirname, 'initial-reads.ts')).initialReportReads, calls,
    finish: value => { status = value; waiting.splice(0).forEach(resolve => resolve()); } };
}

test('Initial report data starts immediately with the same branch/filter keys as browser reads', async () => {
  const run = setup();
  const initial = run.start('/general-ledger?branch=Chicago&q=wire&page=2', true);
  assert.equal(initial.length, 2);
  assert.deepEqual(run.calls, initial.map(item => item.url));
  assert(initial.every(item => item.url.includes('branch=Chicago') && item.url.includes('q=wire')));
  assert(initial[0].url.includes('page=2'));
  assert(!initial[1].url.includes('page='));
  run.finish(200);
  assert.deepEqual(await initial[0].result, { status: 200, data: { amount: 0 } });
});

test('Every workspace initial read matches its actual browser request and sanitizes failures', async () => {
  const cases = [
    ['/income-statement?year=2025&from=1&to=2', '/api/reports/data?report=income&year=2025&from=1&to=2'],
    ['/balance-sheet?asof=2026-06-30', '/api/reports/data?report=balance&asof=2026-06-30'],
    ['/trial-balance?to=2026-06-30', '/api/reports/data?report=trial&to=2026-06-30'],
    ['/t-chart', '/api/reports/data?report=rules'],
    ['/progress?view=rules', '/api/maintenance?view=rules&from=2026-11-27&to=2026-12-03&key=&offset=0&filter='],
    ['/progress?tab=issues', '/api/maintenance/issues'],
    ['/reconciliation?historyAccount=112.100&historyPage=2', '/api/reports/reconciliation?view=overview&historyAccount=112.100&page=2'],
    ['/reconciliation?account=112.100', '/api/reports/reconciliation?view=draft&account=112.100'],
    ['/periods?periodMonth=2026-02-01&review=test', '/api/periods?from=2026-02-01&to=2026-02-28&overviewFrom=2026-01-01&overviewTo=2026-12-31&tab=pending&page=1&status=pending'],
    ['/periods?tab=amount-adjustments', '/api/periods?from=2026-12-01&to=2026-12-31&overviewFrom=2026-01-01&overviewTo=2026-12-31&tab=amount-adjustments&page=1&status=pending'],
  ];
  for (const [page, url] of cases) {
    const run = setup(), initial = run.start(page, true);
    assert.deepEqual(initial.map(item => item.url), [url]);
    run.finish(503);
    assert.deepEqual(await initial[0].result, { status: 503, data: null });
  }
  const run = setup();
  assert.deepEqual(run.start('/account', true), []);
  assert.deepEqual(run.calls, []);
});

test('direct journal and review links begin their drawer reads alongside page data', async () => {
  const run = setup();
  const journal = run.start('/general-ledger?entry=00042', true);
  const review = run.start('/periods?periodMonth=2026-11-01&review=1a2d931f-b94c-4cde-a980-f33e79c98421', true);
  assert.equal(journal.at(-1).url, '/api/reports/journal-entry?entry=42');
  assert.equal(review.at(-1).url, '/api/periods?month=2026-11-01&requestId=1a2d931f-b94c-4cde-a980-f33e79c98421');
  run.finish(200);
  await Promise.all([...journal, ...review].map(item => item.result));
});

test('discrepancy reports preload the selected summary first', async () => {
  const airtable = '/api/maintenance/discrepancy';
  const ledger = airtable + '?report=ledger';
  for (const [path, expected] of [
    ['/discrepancy-reports?tab=old-vercel&section=old-test', [airtable + '?report=old-vercel']],
    ['/discrepancy-reports?period=all', [airtable, ledger]],
    ['/discrepancy-reports?tab=ledger&section=occupancy', [ledger, airtable]],
  ]) {
    const run = setup();
    const initial = run.start(path, true);
    assert.deepEqual(run.calls, expected);
    assert.deepEqual(initial.map(read => read.url), expected);
    run.finish(200);
    await Promise.all(initial.map(read => read.result));
  }
});
