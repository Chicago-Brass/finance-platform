const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const root = path.resolve(__dirname, '../..');

function setup({ journal, statement, workspace, review } = {}) {
  const calls = [], cache = new Map();
  const response = data => Response.json(data ?? { error: 'unavailable' }, { status: data ? 200 : 404 });
  const mocks = {
    '@/app/api/reports/reconciliation/route': { GET: async request => {
      const params = new URL(request.url).searchParams; calls.push(Object.fromEntries(params));
      return params.get('view') === 'log' ? response(statement && { session: statement }) : response(workspace);
    } },
    '@/app/api/periods/route': { GET: async request => { calls.push(Object.fromEntries(new URL(request.url).searchParams)); return response(review); } },
    './report-session': { ledgerRead() { throw Error('No live read is permitted in these checks'); } },
  };
  function load(file) {
    if (!path.extname(file)) file += '.ts';
    if (cache.has(file)) return cache.get(file);
    const module = { exports: {} };
    const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    new Function('require', 'module', 'exports', source)(name => Object.hasOwn(mocks, name) ? mocks[name]
      : name.startsWith('@/') ? load(path.join(root, name.slice(2)))
      : name.startsWith('.') ? load(path.resolve(path.dirname(file), name)) : require(name), module, module.exports);
    if (file.endsWith('/journal-entry.ts')) module.exports.getJournalEntry = async number => { calls.push({ entry: number }); return journal; };
    cache.set(file, module.exports); return module.exports;
  }
  return { ...load(path.join(__dirname, 'sidebar-bounded-server.ts')), calls };
}
const params = input => new URLSearchParams(input);
const snapshotLine = (line_id, amount_cents, extra = {}) => ({ line_id, entry_number: Number(line_id), entry_date: '2026-01-01', description: 'Saved snapshot', counterparty: 'Vendor', reference_number: 'reference', amount_cents, audit_link: null, reversal: false, ...extra });
const account = '112.100', statementId = '178b3462-6435-41ea-91fc-82c349302a24', requestId = '1aeb2ce0-a9f7-4799-9932-df7eb5180178';

test('Bounded readers filter and summarize every record before the first 1000, with a stable next cursor', async () => {
  const lines = Array.from({ length: 1005 }, (_, i) => ({ id: String(i + 1), line_no: i + 1, account_code: i < 1000 ? '112.100' : '211.100', account: { name: 'Example account' }, debit: i === 1004 ? '-1.25' : '1.25', credit: '0.00', notes: i === 1004 ? 'Beyond first page' : null }));
  const run = setup({ journal: { entry_number: 42, entry_date: '2026-01-01', description: 'Synthetic entry', lines } });
  const first = await run.readBoundedSidebar(params({ kind: 'journal', entry: '42' }));
  assert.equal(first.records.length, 1000); assert.equal(first.total, 1005); assert.equal(first.next, '1000');
  assert.equal(first.summary.debit, 125375); assert.equal(first.summary.credit, 0);
  const last = await run.readBoundedSidebar(params({ kind: 'journal', entry: '42', after: first.next }));
  assert.equal(last.records.length, 5); assert.equal(last.next, null); assert.equal(last.summary.debit, first.summary.debit);
  const filtered = await run.readBoundedSidebar(params({ kind: 'journal', entry: '42', q: 'beyond first page', month: '2026-01', lineAccount: '211.100', side: 'debit' }));
  assert.equal(filtered.total, 1); assert.equal(filtered.records[0].id, '1005'); assert.equal(filtered.summary.debit, -125);
  assert.equal(filtered.options.accounts.length, 2, 'filter options describe the full source, not the page');
  await assert.rejects(() => run.readBoundedSidebar(params({ kind: 'journal', entry: '42', after: 'missing' })), /Records changed/);
});

test('Completed statements retain their saved snapshot and group identity without any live-ledger reconstruction', async () => {
  const cleared = { a: snapshotLine('1', 100, { group_key: 'payment/one', payment_date: '2026-02-01' }), b: snapshotLine('2', -25, { group_key: 'payment/one', payment_date: '2026-02-01' }), c: snapshotLine('3', -300, { description: 'Different saved transaction' }) };
  const run = setup({ statement: { id: statementId, account_code: account, opening_cents: 500, ending_cents: 300, cleared, outstanding: [snapshotLine("4", 420, { description: "Outstanding snapshot" })] } });
  const result = await run.readBoundedSidebar(params({ kind: 'statement', account, statement: statementId, q: 'reference', month: '2026-02' }));
  assert.equal(result.total, 1); assert.equal(result.summary.net, 75); assert.equal(result.summary.debit, undefined);
  assert.deepEqual(result.statement.activityCounts, { reconciled: { count: 2, amount: -225 }, outstanding: { count: 1, amount: 420 } }); assert.equal(result.statement.difference, -25);
  assert.equal(result.statement.cleared, undefined);
  assert.equal(result.statement.outstanding, undefined);
  assert.equal(result.records[0].lines.length, 2); assert.equal(result.records[0].key, 'payment/one');
  const outstanding = await run.readBoundedSidebar(params({ kind: 'statement', account, statement: statementId, activity: 'outstanding', q: 'outstanding snapshot' }));
  assert.equal(outstanding.records[0].lines[0].line_id, '4');
  assert.equal(outstanding.summary.net, 420);
  assert.deepEqual(outstanding.statement.activityCounts, result.statement.activityCounts);
  assert.deepEqual(run.calls, Array.from({ length: 2 }, () => ({ view: 'log', account, statement: statementId })));
});

test('Payment breakdown scopes to the selected group and searches all its members', async () => {
  const lines = [snapshotLine('1', 100, { group_key: 'payment/one' }), snapshotLine('2', 200, { group_key: 'payment/one', description: 'Matched member' }), snapshotLine('3', 900, { group_key: 'payment/two' })];
  const run = setup({ workspace: { lines } });
  const result = await run.readBoundedSidebar(params({ kind: 'payment', account, line: '1', q: 'matched member' }));
  assert.equal(result.total, 1); assert.equal(result.records[0].line_id, '2'); assert.equal(result.summary.net, 200);
  assert.deepEqual(run.calls, [{ view: 'draft', account }]);
});

test('Proposed review pairs and reversal lines preserve complete-source cents and apply filters server-side', async () => {
  const review = { item: { kind: 'posting', accounting_date: '2026-11-02', payload: { categories: [{ ruleCode: 'EXP-01', transactionType: 'Proposed invoice', postings: [{ debitAccount: { number: '112.100' }, creditAccount: { number: '211.100' }, amount: '-12.34' }] }] } }, accounts: [{ code: '112.100', name: 'Bank' }, { code: '211.100', name: 'Payable' }], lines: [] };
  const run = setup({ review });
  const result = await run.readBoundedSidebar(params({ kind: 'review', requestId, periodMonth: '2026-11-01', side: 'credit' }));
  assert.equal(result.total, 1); assert.equal(result.summary.credit, -1234); assert.equal(result.records[0].accountCode, '211.100');
  assert.deepEqual(run.calls, [{ month: '2026-11-01', requestId }]);
  review.item.kind = 'reversal'; review.item.payload.categories = []; review.lines = [{ entry_id: 'original', line_no: 1, account_code: '112.100', debit: '0.00', credit: '4.56' }];
  const reversal = await run.readBoundedSidebar(params({ kind: 'review', requestId, periodMonth: '2026-11-01' }));
  assert.equal(reversal.records[0].debit, 456); assert.equal(reversal.records[0].credit, 0);
});

test('Invalid scope identities and filters fail before source reads', async () => {
  const run = setup();
  for (const input of [{ kind: 'statement', account, statement: 'invalid' }, { kind: 'payment', account, line: '1 or true' }, { kind: 'review', requestId, periodMonth: '2026-99-01' }, { kind: 'journal', entry: '42', side: 'unexpected' }]) {
    await assert.rejects(() => run.readBoundedSidebar(params(input)), RangeError);
  }
  assert.deepEqual(run.calls, []);
});

test('Statement first response is small and later pages retain totals, split groups and full-search coverage', async () => {
  const cleared = Object.fromEntries(Array.from({length: 802}, (_,i)=>[String(i), snapshotLine(String(i+1), i===0 ? -25 : 100, { description:i===0?'Last correction':'Deposit' })]));
  const run = setup({statement:{id:statementId,account_code:account,opening_cents:0,ending_cents:80075,cleared}});
  const query = {kind:'statement',account,statement:statementId};
  const first=await run.readBoundedSidebar(params(query));
  assert.equal(first.records.length,150);
  assert.equal(first.total,802);
  assert.equal(first.statement.difference,0);
  const next=await run.readBoundedSidebar(params({...query,after:first.next}));
  assert.equal(next.next,null);
  assert.equal(new Set([...first.records,...next.records].map(g=>g.key)).size,802);
  assert.equal(next.summary.net,80075);
  const filtered=await run.readBoundedSidebar(params({...query,q:'last correction'}));
  assert.equal(filtered.summary.net,-25);
  assert.equal(filtered.total,1);
  assert.deepEqual(filtered.statement,first.statement);
});
