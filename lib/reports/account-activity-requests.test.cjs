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
  const facetCalls = [];
  const facets = { lineCount: 2482, debitLines: 2000, creditLines: 482, offsets: [{ key: '211.100', label: '211.100 Accounts Payable' }] };
  const server = load(source, {
    './ledger': { getTrialBalances: async requests => { calls.push(requests); return [[account('123.45', '2.01')], [account('10.01', '1.00')]]; } },
    './report-session': { ledgerRead: read => read({ rpc: async (name, args) => { facetCalls.push({ name, args }); return { data: facets, error: null }; } }) },
  });
  const period = await server.getAccountActivitySummary(input);
  assert.deepEqual(calls[0], [{ asOf: '2026-11-05', from: '2026-01-01' }, { asOf: '2025-11-05', from: '2025-01-01' }]);
  assert.equal(period.debit, 12345); assert.equal(period.credit, 201); assert.equal(period.previous.net, 901); assert.equal(period.opening, null);
  assert.deepEqual(period.facets, facets);
  assert.deepEqual(facetCalls[0], { name: 'get_account_activity_facets', args: {
    p_account: '112.100', p_from: '2026-01-01', p_to: '2026-11-05', p_branch: null,
  } });
  const balance = await server.getAccountActivitySummary({ ...input, mode: 'balance' });
  assert.deepEqual(calls[1][1], { asOf: '2025-12-31', from: null });
  assert.equal(balance.opening, 901); assert.equal(balance.previous, null);
  for (const invalid of [{ account: '112.100 OR true' }, { from: '2026-02-30' }, { to: '2024-01-01' }, { mode: 'other' }, { from: '2000-01-01' }]) assert.throws(() => server.accountActivityInput({ ...input, ...invalid }), RangeError);
  assert.deepEqual(server.accountActivityInput(input), { ...input, branch: undefined });
});

test('Account lines use one cursor request per page and expose joined source details', async () => {
  const calls = [];
  const cursor = '2026-10-26~4501~2';
  const row = {
    line_id: 'example-line',
    date: '2026-10-26',
    entry_number: 4501,
    line_no: 2,
    debit: '1.23',
    credit: '0.00',
    client_names: ['Example Client'],
    vendor_names: ['Example Vendor'],
    reference_number: 'INV.42',
    source_record_name: 'Example source record',
  };
  const firstPage = [
    ...Array.from({ length: 998 }, (_, index) => ({ ...row, line_id: `line-${index}`, entry_number: 5500 - index, line_no: 1 })),
    { ...row, line_id: 'example-line-1', line_no: 1 },
    row,
  ];
  const server = load(source, { './ledger': {}, './report-session': { ledgerRead: read => read({
    rpc: async (name, args) => {
      calls.push({ name, args });
      return { data: { rows: args.p_cursor_date ? [] : firstPage, hasMore: !args.p_cursor_date }, error: null };
    },
  }) } });

  const scope = { ...input, branch: 'Chicago', q: 'Example Client', month: '2026-10', side: 'debit', offset: '211.100' };
  const result = await server.getAccountActivityLines(server.accountActivityPageInput(scope));
  assert.equal(result.lines.length, 1000);
  assert.deepEqual(result.lines.slice(-2).map(line => line.lineNo), [1, 2]);
  assert.equal(result.lines[0].sourceRecordName, 'Example source record');
  assert.equal(result.lines[0].referenceNumber, 'INV.42');
  assert.deepEqual(result.lines[0].clientNames, ['Example Client']);
  assert.deepEqual(result.lines[0].vendorNames, ['Example Vendor']);
  assert.equal(result.lines[0].debit, 123);
  assert.equal(result.nextCursor, cursor);
  assert.deepEqual(calls, [{ name: 'get_account_activity_slice', args: {
    p_account: '112.100', p_from: '2026-10-01', p_to: '2026-10-31', p_branch: 'Chicago',
    p_query: 'Example Client', p_offset: '211.100', p_side: 'debit',
    p_cursor_date: null, p_cursor_entry: null, p_cursor_line: null,
  } }]);

  assert.deepEqual(await server.getAccountActivityLines(server.accountActivityPageInput({ ...scope, cursor })), { lines: [], nextCursor: null });
  assert.deepEqual(calls[1].args, {
    ...calls[0].args,
    p_cursor_date: '2026-10-26',
    p_cursor_entry: 4501,
    p_cursor_line: 2,
  });
  assert.deepEqual(await server.getAccountActivityLines(server.accountActivityPageInput({ ...scope, month: '2026-12' })), { lines: [], nextCursor: null });
  assert.equal(calls.length, 2, 'a month outside the report range cannot expand it');

  await server.getAccountActivityLines(server.accountActivityPageInput({ ...scope, month: '2026-11' }));
  assert.equal(calls[2].args.p_from, '2026-11-01');
  assert.equal(calls[2].args.p_to, '2026-11-05', 'the final month stops at the report end');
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
    pending[1].resolve(Response.json({ lines: [], nextCursor: null }));
    assert.deepEqual(await lines, { lines: [], nextCursor: null });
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

test('The GET boundary authenticates before reads, rejects bad input and hides database details', async () => {
  let signedIn = true, failed = false, calls = [];
  const server = load(source, { './ledger': {}, './report-session': {} });
  const { GET } = load('app/api/reports/account-activity/route.ts', {
    './report-session': {},
    '@/lib/reports/report-session': { reportUser: async () => { if (!signedIn) throw new Error('signed out'); return { id: 'test' }; } },
    '@/lib/reports/account-activity-server': { ...server, getAccountActivitySummary: async value => { calls.push('summary'); if (failed) throw new Error('private connection details'); return { ...value, debit: 123 }; }, getAccountActivityLines: async value => { calls.push(['lines', value]); return { lines: [], nextCursor: null }; } },
  });
  const request = patch => new Request(`http://localhost/api/reports/account-activity?${new URLSearchParams({ ...input, section: 'summary', ...patch })}`);
  signedIn = false; assert.equal((await GET(request())).status, 401); assert.deepEqual(calls, []);
  signedIn = true;
  assert.equal((await GET(request({ section: 'bad' }))).status, 400);
  assert.equal((await GET(request({ from: 'invalid' }))).status, 400); assert.deepEqual(calls, []);
  const summary = await GET(request()); assert.equal(summary.status, 200); assert.equal(summary.headers.get('cache-control'), 'private, no-store'); assert.equal((await summary.json()).debit, 123);
  for (const patch of [{ side: 'other' }, { month: '2026-13' }, { cursor: 'garbage' }, { cursor: '2026-02-30~1~2' }]) {
    assert.equal((await GET(request({ section: 'lines', ...patch }))).status, 400);
  }
  assert.deepEqual(calls, ['summary']);
  const params = { section: 'lines', q: 'Invoice 42', side: 'credit', offset: 'split', cursor: '2026-11-03~24~2' };
  const lines = await GET(request(params));
  assert.equal(lines.status, 200);
  assert.deepEqual(await lines.json(), { lines: [], nextCursor: null });
  assert.deepEqual(calls[1], ['lines', server.accountActivityPageInput({ ...input, ...params })]);
  failed = true; const error = await GET(request()); assert.equal(error.status, 503); assert.doesNotMatch(await error.text(), /private connection/);
});


test('Account request cache keeps report scope, filters and cursors distinct', async () => {
  const { cachedAccountActivity, readAccountActivity } = load('lib/reports/account-activity-client.ts');
  const previousFetch = global.fetch, requests = [], cache = new Map();
  const { signal } = new AbortController();
  const branch = { ...input, branch: 'Chicago' };
  global.fetch = async url => {
    requests.push(new URL(url, 'http://localhost').searchParams);
    return Response.json({ lines: [{ id: String(requests.length) }], nextCursor: null });
  };

  try {
    const params = { filters: { query: 'R004501', month: '2026-10', offset: 'split', side: 'credit' } };
    const first = await readAccountActivity(cache, branch, 'lines', signal, params);
    assert.deepEqual(await readAccountActivity(cache, branch, 'lines', signal, params), first);
    await readAccountActivity(cache, { ...branch, branch: 'Milwaukee' }, 'lines', signal, params);
    await readAccountActivity(cache, branch, 'lines', signal, { filters: { ...params.filters, side: 'debit' } });
    await readAccountActivity(cache, branch, 'lines', signal, { ...params, cursor: '2026-10-26~4501~2' });
    assert.equal(requests.length, 4);
    assert.equal(requests[0].get('branch'), 'Chicago');
    assert.equal(requests[0].get('q'), 'R004501');
    assert.equal(requests[0].get('offset'), 'split');
    assert.equal(requests[0].get('month'), '2026-10');
    assert.equal(requests[1].get('branch'), 'Milwaukee');
    assert.equal(requests[2].get('side'), 'debit');
    assert.equal(requests[3].get('cursor'), '2026-10-26~4501~2');
    cache.get(requests[0].toString()).expiresAt = 0;
    assert.equal(cachedAccountActivity(cache, branch, 'lines', params), undefined);
    assert.notDeepEqual(await readAccountActivity(cache, branch, 'lines', signal, params), first);
    assert.equal(requests.length, 5, 'an expired page is refreshed');
  } finally { global.fetch = previousFetch; }
});
