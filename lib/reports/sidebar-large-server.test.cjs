const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const root = path.resolve(__dirname, '../..');

function harness(reply) {
  const calls = [], cache = new Map();
  const session = { ledgerRead: fn => fn({ rpc: async (name, args) => { calls.push([name, args]); return reply; } }) };
  function load(file) {
    if (!path.extname(file)) file += fs.existsSync(file + '.ts') ? '.ts' : '.tsx';
    if (cache.has(file)) return cache.get(file);
    const module = { exports: {} };
    const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    new Function('require', 'module', 'exports', source)(name => name === './report-session' ? session : name === './ledger' ? {}
      : name.startsWith('@/') ? load(path.join(root, name.slice(2)))
      : name.startsWith('.') ? load(path.resolve(path.dirname(file), name)) : require(name), module, module.exports);
    cache.set(file, module.exports);
    return module.exports;
  }
  return { calls, ...load(path.join(__dirname, 'sidebar-large-server.ts')) };
}
const account = 'kind=account&account=211.100&mode=balance&from=2026-01-01&to=2026-12-31';
const journal = { id: 'entry-id', entryNumber: 21, postedAt: '2026-12-03T12:00:00.123456+00:00', lines: [{ debit: '1.00', credit: '0.00' }] };
const rulePage = () => ({ records: [journal], total: 1005, next: '{"postedAt":"2026-12-03T12:00:00.123456+00:00","entry":21}',
  summary: { debit: 100500, credit: 100500 }, options: { months: [], accounts: [] } });

test('Account adapter maps validated scope, filters and exact cursor, with full filtered summary', async () => {
  const line = { id: 'line', date: '2026-01-02', entry: 12, lineNo: 2, debit: -100, credit: 0 };
  const data = { lines: [line], truncated: true, total: 1005, totalLines: 1400, debitLines: 1200, creditLines: 200, summary: { debit: 100300, credit: 0 }, months: [], offsets: [] };
  const api = harness({ data, error: null });
  const params = new URLSearchParams(account + '&q=+Vendor+&month=2026-01&offset=112.100&side=debit&branch=no-branch');
  params.set('after', JSON.stringify({ date: '2026-01-02', entry: 13, line: 1 }));
  const result = await api.readAccountSidebar(params);
  assert.deepEqual(result, { records: [line], total: 1005, next: JSON.stringify({ date: '2026-01-02', entry: 12, line: 2 }),
    accountCounts: { total: 1400, debit: 1200, credit: 200 }, summary: data.summary, options: { months: [], offsets: [] } });
  assert.deepEqual(api.calls[0], ['get_account_activity_filtered', { p_account: '211.100', p_from: '2026-01-01', p_to: '2026-12-31', p_branch: 'no-branch',
    p_query: 'Vendor', p_month: '2026-01', p_offset: '112.100', p_side: 'debit', p_after_date: '2026-01-02', p_after_entry: 13, p_after_line: 1 }]);
});

test('Rule adapter retains full journals and microsecond cursor precision while sharing account and side filters', async () => {
  const data = rulePage(), api = harness({ data, error: null });
  const params = new URLSearchParams('kind=rule&rule=PAY-01&from=2026-01-01&to=2026-12-31&month=2026-12&lineAccount=211.100&side=credit&q=invoice');
  params.set('after', JSON.stringify({ postedAt: journal.postedAt, entry: 22 }));
  assert.deepEqual(await api.readRuleSidebar(params), data);
  assert.deepEqual(api.calls[0], ['get_sidebar_rule_journals', { p_rule: 'PAY-01', p_from: '2026-01-01', p_to: '2026-12-31', p_query: 'invoice', p_month: '2026-12',
    p_account: '211.100', p_side: 'credit', p_after_at: journal.postedAt, p_after_entry: 22 }]);
});

test('Attempt adapter forwards global search, outcome and the timestamp/UUID keyset', async () => {
  const data = { records: [], total: 0, next: null, summary: { succeeded: 0, failed: 0, pending: 0 }, options: { months: [] } };
  const api = harness({ data, error: null }), id = '66696653-4709-4cce-8034-9e64931e2b85';
  const params = new URLSearchParams('kind=attempts&rule=PAY-01&outcome=failed&q=missing');
  params.set('after', JSON.stringify({ at: '2026-12-03T00:00:00Z', id }));
  assert.deepEqual(await api.readRuleSidebar(params), data);
  assert.deepEqual(api.calls[0], ['get_sidebar_rule_attempts', { p_rule: 'PAY-01', p_from: null, p_to: null, p_query: 'missing', p_month: '',
    p_outcome: 'failed', p_after_at: '2026-12-03T00:00:00Z', p_after_id: id }]);
});

test('Malformed, incomplete, oversized and unsafe cursors fail before any database read', async () => {
  for (const [scope, read, cursors] of [
    [account, 'readAccountSidebar', ['[]', '{}', '{', '{"date":"2026-01-01","entry":1}', '{"date":"2026-01-01","entry":1,"line":1.5}']],
    ['kind=rule&rule=PAY-01', 'readRuleSidebar', ['[]', '{}', '{"postedAt":"2032-02-30T00:00:00Z","entry":1}', '{"postedAt":null,"entry":9007199254740992}', 'x'.repeat(1001)]],
    ['kind=attempts&rule=PAY-01', 'readRuleSidebar', ['{}', '{"at":"2026-01-01T00:00:00Z"}', '{"at":"2026-01-01T00:00:00Z","id":"bad"}']],
  ]) for (const after of cursors) {
    const api = harness({ data: null, error: null }), params = new URLSearchParams(scope);
    params.set('after', after);
    await assert.rejects(() => api[read](params), RangeError);
    assert.deepEqual(api.calls, []);
  }
});

test('Invalid dates and filters fail before any database read', async () => {
  for (const suffix of ['&from=2026-02-30', '&from=2026-12-31&to=2026-01-01', '&side=unknown', '&lineAccount=bad', '&q=' + 'a'.repeat(201)]) {
    const api = harness({ data: null, error: null });
    await assert.rejects(() => api.readRuleSidebar(new URLSearchParams('kind=rule&rule=PAY-01' + suffix)), RangeError);
    assert.deepEqual(api.calls, []);
  }
});

test('RPC failures keep private database details out of adapter errors', async () => {
  for (const [scope, read] of [[account, 'readAccountSidebar'], ['kind=rule&rule=PAY-01', 'readRuleSidebar'], ['kind=attempts&rule=PAY-01', 'readRuleSidebar']]) {
    const api = harness({ data: null, error: { message: 'private database detail' } });
    await assert.rejects(() => api[read](new URLSearchParams(scope)), error => !error.message.includes('private database'));
  }
});

test('Unsafe monetary totals, row amounts and counts are rejected before JSON serialization', async () => {
  for (const change of [data => { data.total = 2 ** 53; }, data => { data.summary.debit = 2 ** 53; }, data => { data.records[0] = { ...journal, lines: [{ debit: '9007199254740992', credit: 0 }] }; }]) {
    const data = rulePage(); change(data);
    const api = harness({ data, error: null });
    await assert.rejects(() => api.readRuleSidebar(new URLSearchParams('kind=rule&rule=PAY-01')), /range|precision/);
  }
  const api = harness({ data: { records: [], total: 0, next: null, summary: { failed: -1 }, options: { months: [] } }, error: null });
  await assert.rejects(() => api.readRuleSidebar(new URLSearchParams('kind=attempts&rule=PAY-01')), /outcome count/);
});
