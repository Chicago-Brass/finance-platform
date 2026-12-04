const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const root = path.resolve(__dirname, '../..');
function load(file, mocks = {}, cache = new Map()) {
  file = path.resolve(root, file);
  if (cache.has(file)) return cache.get(file);
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const localRequire = name => name in mocks ? mocks[name] : name.startsWith('@/') ? load(`${name.slice(2)}.ts`, mocks, cache) : name.startsWith('.') ? load(path.relative(root, path.resolve(path.dirname(file), `${name}.ts`)), mocks, cache) : require(name);
  new Function('require', 'module', 'exports', code)(localRequire, module, module.exports);
  cache.set(file, module.exports);
  return module.exports;
}
const input = { account: '112.100', mode: 'period', from: '2026-01-01', to: '2026-11-05' };
const account = (debit, credit) => ({ account_number: '112.100', account_name: 'Operating bank', normal_balance: 'debit', total_debit: debit, total_credit: credit });
const source = 'lib/reports/account-activity-server.ts';

test('Account totals use one batched read, with exact cents and the proper comparison dates', async () => {
  const calls = [];
  const server = load(source, { './ledger': { getTrialBalances: async requests => { calls.push(requests); return [[account('123.45', '2.01')], [account('10.01', '1.00')]]; } } });
  const period = await server.getAccountActivitySummary(input);
  assert.deepEqual(calls[0], [{ asOf: '2026-11-05', from: '2026-01-01' }, { asOf: '2025-11-05', from: '2025-01-01' }]);
  assert.equal(period.debit, 12345); assert.equal(period.credit, 201); assert.equal(period.previous.net, 901); assert.equal(period.opening, null);
  const balance = await server.getAccountActivitySummary({ ...input, mode: 'balance' });
  assert.deepEqual(calls[1][1], { asOf: '2025-12-31', from: null });
  assert.equal(balance.opening, 901); assert.equal(balance.previous, null);
  for (const invalid of [{ account: '112.100 OR true' }, { from: '2026-02-30' }, { to: '2024-01-01' }, { mode: 'other' }, { from: '2000-01-01' }]) assert.throws(() => server.accountActivityInput({ ...input, ...invalid }), RangeError);
  assert.deepEqual(server.accountActivityInput(input), { ...input, branch: undefined });
});

test('Drawer lines use one filtered cursor request and retain full-dataset metadata', async () => {
  const calls = [], page = { lines: [{ id: 'older', date: '2026-01-01', entry: 12, lineNo: 2 }],
    truncated: true, total: 4000, totalLines: 6000, debitLines: 3000, creditLines: 3000, offsets: [] };
  const server = load(source, { './ledger': {}, './report-session': { ledgerRead: read => read({
    rpc: async (name, args) => { calls.push({ name, args }); return { data: page, error: null }; },
  }) } });
  const selected = server.accountActivityPageInput({ q: ' Client name ', month: '2026-01', side: 'credit', offset: 'split',
    afterDate: '2026-01-15', afterEntry: '42', afterLine: '2' });
  assert.equal(await server.getAccountActivityLines({ ...input, branch: 'no-branch' }, selected), page);
  assert.deepEqual(calls, [{ name: 'get_account_activity_filtered', args: {
    p_account: '112.100', p_from: input.from, p_to: input.to, p_branch: 'no-branch',
    p_query: 'Client name', p_month: '2026-01', p_side: 'credit', p_offset: 'split',
    p_after_date: '2026-01-15', p_after_entry: 42, p_after_line: 2,
  } }]);
  for (const invalid of [{ q: 'x'.repeat(201) }, { month: '2026-13' }, { offset: 'bad' }, { side: 'other' },
    { afterDate: '2026-01-01' }, { afterDate: '2026-02-30', afterEntry: '1', afterLine: '1' }]) {
    assert.throws(() => server.accountActivityPageInput(invalid), RangeError);
  }
});

test('Summary and lines start independently; only successful, non-aborted data is cached per report', async () => {
  const { readAccountActivity } = load('lib/reports/account-activity-client.ts');
  const previousFetch = global.fetch, pending = [], cache = new Map(), controller = new AbortController();
  global.fetch = (url, options) => new Promise(resolve => pending.push({ url, options, resolve }));
  try {
    const summary = readAccountActivity(cache, input, 'summary', controller.signal);
    const lines = readAccountActivity(cache, input, 'lines', controller.signal);
    assert.equal(pending.length, 2, 'both requests have started before either completes');
    assert.ok(pending.every(call => call.options.cache === 'no-store' && call.options.signal === controller.signal));
    pending[1].resolve(Response.json({ lines: [], truncated: false }));
    assert.deepEqual(await lines, { lines: [], truncated: false });
    assert.equal(cache.size, 1, 'lines are usable while totals are pending');
    pending[0].resolve(Response.json({ debit: 12345 }));
    assert.deepEqual(await summary, { debit: 12345 });
    assert.deepEqual(await readAccountActivity(cache, input, 'summary', controller.signal), { debit: 12345 });
    assert.equal(pending.length, 2, 'reopening the same report account uses memory, with no request');
    const failed = readAccountActivity(cache, { ...input, account: '112.200' }, 'summary', controller.signal);
    pending[2].resolve(Response.json({ error: 'failed' }, { status: 503 }));
    await assert.rejects(() => failed); assert.equal(cache.size, 2);
    const aborted = new AbortController();
    const stale = readAccountActivity(cache, { ...input, account: '112.300' }, 'summary', aborted.signal);
    aborted.abort(); pending[3].resolve(Response.json({ debit: 999 })); await stale;
    assert.equal(cache.size, 2, 'an abandoned account cannot populate the report cache');
    const freshReport = new Map();
    const refreshed = readAccountActivity(freshReport, input, 'summary', controller.signal);
    pending[4].resolve(Response.json({ debit: 222 })); assert.deepEqual(await refreshed, { debit: 222 });
  } finally { global.fetch = previousFetch; }
});

test('Sidebar page caches separate filters and cursors while totals reuse the same range', async () => {
  const { readAccountActivity } = load('lib/reports/account-activity-client.ts');
  const previousFetch = global.fetch, urls = [], cache = new Map(), signal = new AbortController().signal;
  global.fetch = async url => { urls.push(url); return Response.json({ lines: [], truncated: false }); };
  const filters = { query: 'Client name', month: '2026-01', offset: 'split', side: 'credit' };
  const selected = { ...input, branch: 'Chicago', filters };
  try {
    await readAccountActivity(cache, selected, 'lines', signal);
    await readAccountActivity(cache, selected, 'lines', signal);
    assert.equal(urls.length, 1, 'reopening the same filtered page must reuse it');
    await readAccountActivity(cache, { ...selected, cursor: { date: '2026-01-15', entry: 42, line: 2 } }, 'lines', signal);
    await readAccountActivity(cache, { ...selected, filters: { ...filters, query: 'Other client' } }, 'lines', signal);
    const cursor = new URL(urls[1], 'http://localhost').searchParams;
    for (const [key,value] of Object.entries({ q: 'Client name', month: '2026-01', offset: 'split', side: 'credit', afterDate: '2026-01-15', afterEntry: '42', afterLine: '2' })) assert.equal(cursor.get(key), value);
    assert.equal(urls.length, 3, 'a different cursor or search must read its own page');
    await readAccountActivity(cache, selected, 'summary', signal);
    await readAccountActivity(cache, { ...selected, filters: { ...filters, side: 'debit' } }, 'summary', signal);
    assert.equal(urls.length, 4, 'line filters must not reload unchanged financial totals');
    assert(!urls[3].includes('q='));
  } finally { global.fetch = previousFetch; }
});

test('The GET boundary authenticates before reads, rejects bad input and hides database details', async () => {
  let signedIn = true, failed = false, calls = [];
  const server = load(source, { './ledger': {} });
  const { GET } = load('app/api/reports/account-activity/route.ts', {
    '@/lib/reports/report-session': { reportUser: async () => { if (!signedIn) throw new Error('signed out'); return { id: 'test' }; } },
    '@/lib/reports/account-activity-server': { ...server, getAccountActivitySummary: async value => { calls.push('summary'); if (failed) throw new Error('private connection details'); return { ...value, debit: 123 }; }, getAccountActivityLines: async () => { calls.push('lines'); return { lines: [], truncated: false }; } },
  });
  const request = patch => new Request(`http://localhost/api/reports/account-activity?${new URLSearchParams({ ...input, section: 'summary', ...patch })}`);
  signedIn = false; assert.equal((await GET(request())).status, 401); assert.deepEqual(calls, []);
  signedIn = true;
  assert.equal((await GET(request({ section: 'bad' }))).status, 400);
  assert.equal((await GET(request({ from: 'invalid' }))).status, 400); assert.deepEqual(calls, []);
  const summary = await GET(request()); assert.equal(summary.status, 200); assert.equal(summary.headers.get('cache-control'), 'private, no-store'); assert.equal((await summary.json()).debit, 123);
  const lines = await GET(request({ section: 'lines' })); assert.equal(lines.status, 200); assert.deepEqual(calls, ['summary', 'lines']);
  failed = true; const error = await GET(request()); assert.equal(error.status, 503); assert.doesNotMatch(await error.text(), /private connection/);
});


test('Account drill-down keeps branch on summary, line queries and cache requests', async () => {
  const calls = [];
  const server = load(source, { './ledger': {
    getTrialBalances: async (requests, branch) => { calls.push(['summary',branch]); return [[account('1.00','0.00')],[]]; },
    }, './report-session': { ledgerRead: read => read({ rpc: async (_name,args) => { calls.push(['lines',args.p_branch]); return {data:{lines:[],truncated:false},error:null}; } })
  } });
  const selected = server.accountActivityInput({...input,branch:'Chicago'});
  await server.getAccountActivitySummary(selected);
  await server.getAccountActivityLines(selected);
  assert.deepEqual(calls,[['summary','Chicago'],['lines','Chicago']]);
  const {readAccountActivity} = load('lib/reports/account-activity-client.ts');
  const previousFetch=global.fetch, urls=[], cache=new Map();
  global.fetch=async url=>{urls.push(url);return Response.json({debit:100});};
  try {
    await readAccountActivity(cache,selected,'summary',new AbortController().signal);
    await readAccountActivity(cache,{...selected,branch:'Milwaukee'},'summary',new AbortController().signal);
    assert.equal(new URL(urls[0],'http://localhost').searchParams.get('branch'),'Chicago');
    assert.equal(urls.length,2,'another branch never reuses the selected branch totals');
  } finally {global.fetch=previousFetch;}
});

test('Account export walks past the fourth page and restores drawer order', async () => {
  const calls = [];
  const server = load(source, { './ledger': {
    getGeneralLedger: async (from, to, page, filters, take) => {
      calls.push({ page, filters, take });
      const count = page < 5 ? 500 : 2;
      return { rows: Array.from({ length: count }, (_, index) => ({
        date: from, entry_number: page === 5 ? 2001 : 500 * (page - 1) + index + 1,
        line_no: page === 5 ? index + 1 : 1, line_id: `${page}:${index}`, debit: 1, credit: 0,
      })), hasNext: page < 5 };
    },
    getLedgerPartyDetails: async () => new Map([[2001, { source_record_name: 'Last page entry' }]]),
  } });
  const { readAccountActivityExport } = load('lib/reports/account-activity-client.ts');
  const previousFetch = global.fetch;
  const selected = { ...input, branch: 'Chicago' };
  global.fetch = async (url, { cache }) => {
    const params = new URL(url, 'http://localhost').searchParams;
    assert.equal(params.get('section'), 'export');
    assert.equal(cache, 'no-store');
    return Response.json(await server.getAccountActivityExportPage(server.accountActivityInput(Object.fromEntries(params)), Number(params.get('page'))));
  };
  try {
    const rows = await readAccountActivityExport(selected, new AbortController().signal);
    assert.equal(rows.length, 2002);
    assert.deepEqual(rows.slice(0, 2).map(row => [row.lineNo, row.sourceRecordName]), [[1, 'Last page entry'], [2, 'Last page entry']]);
    assert.deepEqual(calls.map(call => call.page), [1, 2, 3, 4, 5]);
    assert.ok(calls.every(({ filters, take }) => filters.account === input.account && filters.branch === 'Chicago' && take === 500));
    global.fetch = async () => Response.json({}, { status: 503 });
    await assert.rejects(() => readAccountActivityExport(selected, new AbortController().signal), /could not be loaded/);
  } finally {
    global.fetch = previousFetch;
  }
});
