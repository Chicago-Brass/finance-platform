const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), ts = require('typescript');

function route() {
  let allowed = true, failure;
  const calls = [], page = { records: [], total: 0, next: null, summary: {}, options: { months: [] } };
  const read = name => async params => { calls.push([name, params.get('kind'), params.get('q')]); if (failure) throw failure; return page; };
  const mocks = {
    '@/lib/reports/report-session': { reportUser: async () => { if (!allowed) throw Error('No session'); return { id: 'viewer' }; } },
    '@/lib/reports/sidebar-large-server': { readAccountSidebar: read('account'), readRuleSidebar: read('rule') },
    '@/lib/reports/sidebar-bounded-server': { readBoundedSidebar: read('bounded') },
  };
  const module = { exports: {} };
  const source = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../../app/api/reports/sidebar/route.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function('require', 'module', 'exports', source)(name => mocks[name], module, module.exports);
  return { ...module.exports, calls, page, deny() { allowed = false; }, fail(error) { failure = error; } };
}
const request = kind => new Request(`https://finance.example/api/reports/sidebar?kind=${kind}&q=sample`);

test('Every sidebar uses authenticated private reads with the proper authoritative source', async () => {
  const api = route();
  for (const kind of ['account', 'rule', 'attempts', 'journal', 'statement', 'payment', 'review']) {
    const response = await api.GET(request(kind));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), api.page);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.match(response.headers.get('server-timing'), /^sidebar;dur=\d+\.\d$/);
    assert.deepEqual(api.calls.at(-1), [kind === 'account' ? 'account' : ['rule', 'attempts'].includes(kind) ? 'rule' : 'bounded', kind, 'sample']);
  }
  assert.equal((await api.GET(request('invalid'))).status, 400);
  api.deny();
  const before = api.calls.length;
  assert.equal((await api.GET(request('account'))).status, 401);
  assert.equal(api.calls.length, before);
});

test('Sidebar validation and read failures retain status without exposing database details', async () => {
  const api = route();
  api.fail(new RangeError('Choose valid filters.'));
  let response = await api.GET(request('account'));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'Choose valid filters.' });
  api.fail(new Error('private database host and credentials'));
  response = await api.GET(request('journal'));
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /private database|credentials/);
});
