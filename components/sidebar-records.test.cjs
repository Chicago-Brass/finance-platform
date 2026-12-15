const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');

function load(file, mocks = {}, cache = new Map()) {
  if (!path.extname(file)) file += fs.existsSync(file + '.tsx') ? '.tsx' : '.ts';
  if (cache.has(file)) return cache.get(file);
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const local = name => Object.hasOwn(mocks, name) ? mocks[name] : name.endsWith('.css') ? {}
    : name.startsWith('@/') ? load(path.join(root, name.slice(2)), mocks, cache)
    : name.startsWith('.') ? load(path.resolve(path.dirname(file), name), mocks, cache) : require(name);
  new Function('require', 'module', 'exports', code)(local, module, module.exports);
  cache.set(file, module.exports);
  return module.exports;
}
const { EMPTY_SIDEBAR_FILTERS, parseSidebarFilters, appendSidebarFilters } = load(path.join(root, 'lib/reports/sidebar-records.ts'));
const tick = () => new Promise(setImmediate);
const getId = row => row.id;
const page = (ids, next = null, total = ids.length) => ({ records: ids.map(id => ({ id })), next, total, summary: { debit: 12345, credit: 100 }, options: { months: [] } });

function network() {
  const calls = [], cache = new Map();
  let revision = 0;
  const { cachedReport, readReport } = load(path.join(root, 'lib/reports/report-data-client.ts'));
  const fetch = global.fetch;
  global.fetch = (url, options) => new Promise((resolve, reject) => calls.push({ url, options, resolve: data => resolve(Response.json(data)), reject }));
  const read = url => readReport(cache, url);
  const refresh = () => { cache.clear(); revision++; };
  return { calls, read, peek: url => cachedReport(cache, url), refresh, get revision() { return revision; }, restore: () => { global.fetch = fetch; } };
}

function harness(net, initialUrl = '/api/sidebar?kind=account&key=112.100', firstPage) {
  const slots = [], pending = [];
  let at = 0, url = initialUrl, value;
  const same = (left, right) => left && right && left.length === right.length && left.every((item, index) => Object.is(item, right[index]));
  const hooks = {
    useState(initial) {
      const index = at++;
      slots[index] ??= { value: typeof initial === 'function' ? initial() : initial };
      return [slots[index].value, next => { slots[index].value = typeof next === 'function' ? next(slots[index].value) : next; }];
    },
    useRef(initial) { const index = at++; slots[index] ??= { current: initial }; return slots[index]; },
    useMemo(factory, deps) { const index = at++; if (!slots[index] || !same(slots[index].deps, deps)) slots[index] = { value: factory(), deps }; return slots[index].value; },
    useCallback(callback, deps) { const index = at++; if (!slots[index] || !same(slots[index].deps, deps)) slots[index] = { value: callback, deps }; return slots[index].value; },
    useEffect(callback, deps) {
      const index = at++;
      if (!slots[index] || !same(slots[index].deps, deps)) {
        const previous = slots[index];
        slots[index] = { deps, cleanup: previous?.cleanup };
        pending.push(() => { previous?.cleanup?.(); slots[index].cleanup = callback(); });
      }
    },
  };
  const { useSidebarRecords } = load(path.join(__dirname, 'useSidebarRecords.ts'), {
    react: hooks,
    './ReportData': { useReportPeek: () => net.peek, useReportRead: () => net.read, useReportRefresh: () => net.refresh, useReportRevision: () => net.revision },
    './useDrawerUrl': { useDrawerUrl: () => ({ params: new URLSearchParams(), update() {} }) },
  });
  const render = nextUrl => {
    if (nextUrl) url = nextUrl;
    at = 0; value = useSidebarRecords({ url, getId, firstPage });
    pending.splice(0).forEach(effect => effect());
    return value;
  };
  return { render, get value() { return value; }, unmount: () => slots.forEach(slot => slot?.cleanup?.()) };
}

test('Sidebar filter boundary validates every filter and preserves the owning scope in canonical URLs', () => {
  const filters = parseSidebarFilters(new URLSearchParams({ q: '  literal %_ name  ', month: '2026-02', lineAccount: '211.100', offset: 'split', side: 'credit', outcome: 'pending' }));
  assert.deepEqual(filters, { query: 'literal %_ name', month: '2026-02', account: '211.100', offset: 'split', side: 'credit', outcome: 'pending' });
  const url = new URL(appendSidebarFilters('/api/reports/account-activity?account=112.100&after=old', filters), 'https://finance.example');
  assert.equal(url.searchParams.get('account'), '112.100');
  assert.equal(url.searchParams.get('lineAccount'), '211.100');
  assert.equal(url.searchParams.get('after'), null);
  assert.deepEqual(parseSidebarFilters(url.searchParams), filters);
  assert.equal(appendSidebarFilters(url.pathname + url.search, EMPTY_SIDEBAR_FILTERS), '/api/reports/account-activity?account=112.100');
  for (const bad of [{ q: 'x'.repeat(201) }, { month: '2026-13' }, { lineAccount: '211.100 or true' }, { offset: 'other' }, { side: 'other' }, { outcome: 'other' }]) {
    assert.throws(() => parseSidebarFilters(new URLSearchParams(bad)), RangeError);
  }
});

test('Two sidebar consumers share a cached read and closing one never aborts the other', async () => {
  const net = network();
  try {
    const first = harness(net), second = harness(net);
    first.render(); second.render();
    assert.equal(net.calls.length, 1);
    assert.equal(net.calls[0].options.signal, undefined);
    first.unmount();
    net.calls[0].resolve(page(['one']));
    await tick();
    assert.deepEqual(second.render().records, [{ id: 'one' }]);
    const reopened = harness(net);
    const immediate = reopened.render();
    assert.equal(immediate.pending, false);
    assert.deepEqual(immediate.records, [{ id: 'one' }]);
    assert.equal(net.calls.length, 1);
  } finally { net.restore(); }
});

test('Changing filters ignores stale results while the private cache can safely finish its old read', async () => {
  const net = network();
  try {
    const ui = harness(net);
    ui.render();
    ui.render('/api/sidebar?kind=account&key=112.100&q=new');
    net.calls[1].resolve(page(['new'])); await tick();
    assert.deepEqual(ui.render().records, [{ id: 'new' }]);
    net.calls[0].resolve(page(['old'])); await tick();
    assert.deepEqual(ui.render().records, [{ id: 'new' }]);
  } finally { net.restore(); }
});

test('The actual scroll root can mount after records resolve and still observes one next-page read', async () => {
  const net = network(), previous = global.IntersectionObserver, observed = [];
  let callback, options;
  global.IntersectionObserver = class {
    constructor(fn, settings) { callback = fn; options = settings; }
    observe(element) { observed.push(element); }
    disconnect() {}
  };
  try {
    const ui = harness(net);
    ui.render(); net.calls[0].resolve(page(['one'], 'cursor-one', 2)); await tick();
    const loaded = ui.render();
    assert.equal(observed.length, 0, 'metadata has not mounted its record container yet');
    const scroll = { scrollTo() {} }, sentinel = {};
    loaded.scrollRef.current = scroll; loaded.sentinelRef.current = sentinel;
    ui.render();
    assert.equal(options.root, scroll);
    assert.equal(options.rootMargin, '800px 0px');
    assert.deepEqual(observed, [sentinel]);
    callback([{ isIntersecting: true }]); callback([{ isIntersecting: true }]);
    assert.equal(net.calls.length, 2);
    net.calls[1].resolve(page(['two'], null, 2)); await tick();
    assert.deepEqual(ui.render().records.map(getId), ['one', 'two']);
  } finally { net.restore(); global.IntersectionObserver = previous; }
});

test('Infinite loading is synchronous guarded, preserves rows on failure and resets after refresh', async () => {
  const net = network();
  try {
    const ui = harness(net);
    ui.render(); net.calls[0].resolve(page(['one', 'two'], 'cursor-one', 4)); await tick();
    const first = ui.render();
    const loading = first.loadMore();
    await first.loadMore();
    assert.equal(net.calls.length, 2, 'two observer/button events start only one cursor read');
    assert.equal(new URL(net.calls[1].url, 'https://finance.example').searchParams.get('after'), 'cursor-one');
    assert.deepEqual(ui.render().records, first.records);
    net.calls[1].reject(new Error('offline')); await loading;
    assert.equal(ui.render().moreError, true);
    assert.deepEqual(ui.value.records, first.records);
    const again = ui.value.loadMore();
    net.calls[2].resolve(page(['three', 'four'], null, 4)); await again;
    assert.deepEqual(ui.render().records.map(getId), ['one', 'two', 'three', 'four']);
    ui.value.retry(); ui.render();
    assert.equal(ui.render().pending, true);
    assert.equal(net.calls.length, 4);
    net.calls[3].resolve(page(['fresh'])); await tick();
    assert.deepEqual(ui.render().records, [{ id: 'fresh' }]);
  } finally { net.restore(); }
});

test('A late cursor response cannot append after revision changes or a drawer unmounts', async () => {
  const net = network();
  try {
    const ui = harness(net);
    ui.render(); net.calls[0].resolve(page(['one'], 'cursor-one', 2)); await tick();
    const old = ui.render().loadMore();
    net.refresh(); ui.render();
    net.calls[2].resolve(page(['fresh'])); await tick();
    net.calls[1].resolve(page(['old-two'], null, 2)); await old;
    assert.deepEqual(ui.render().records, [{ id: 'fresh' }]);
    ui.unmount();
  } finally { net.restore(); }
});

test('Changed cursor totals preserve the original list and summary until a coherent reload', async () => {
  const net = network();
  try {
    const ui = harness(net);
    ui.render(); net.calls[0].resolve(page(['one', 'two'], 'cursor-one', 4)); await tick();
    const first = ui.render(), loading = first.loadMore();
    net.calls[1].resolve({ ...page(['three', 'four'], null, 5), summary: { debit: 99999, credit: 100 } }); await loading;
    const failed = ui.render();
    assert.equal(failed.moreError, true);
    assert.deepEqual(failed.records, first.records);
    assert.deepEqual(failed.summary, first.summary);
    assert.equal(failed.total, 4);
    assert.equal(failed.next, 'cursor-one');
    failed.retry(); ui.render();
    net.calls[2].resolve(page(['newest', 'one'], 'new-cursor', 5)); await tick();
    assert.deepEqual(ui.render().records.map(getId), ['newest', 'one']);
    assert.equal(ui.value.total, 5);
    assert.equal(ui.value.moreError, false);
  } finally { net.restore(); }
});

test('Full export walks cached and unloaded pages without changing the visible list', async () => {
  const net = network();
  try {
    const ui = harness(net);
    ui.render(); net.calls[0].resolve(page(['one', 'two'], 'cursor-one', 4)); await tick();
    const list = ui.render(), exported = list.exportAll(); await tick();
    assert.equal(net.calls.length, 2);
    net.calls[1].resolve(page(['three', 'four'], null, 4));
    assert.deepEqual((await exported).map(getId), ['one', 'two', 'three', 'four']);
    assert.equal(ui.render().records.length, 2);
    assert.equal((await ui.value.exportAll()).length, 4);
    assert.equal(net.calls.length, 2, 'an unchanged second export reuses page reads');
  } finally { net.restore(); }
});

test('A fetched 1,000-record batch renders in guarded 100-record steps before fetching the next cursor', async () => {
  const net = network();
  try {
    const ui = harness(net);
    ui.render();
    net.calls[0].resolve(page(Array.from({ length: 1000 }, (_, index) => `record-${index}`), 'after-1000', 1005)); await tick();
    const first = ui.render();
    assert.equal(first.records.length, 100);
    assert.equal(first.loadedCount, 1000);
    assert.equal(first.total, 1005);
    assert.equal(first.summary.debit, 12345);
    assert.equal(first.hasMore, true);
    const reveal = first.loadMore(); await first.loadMore(); await reveal;
    assert.equal(ui.render().records.length, 200, 'same-tick observer/button events reveal only one render step');
    assert.equal(net.calls.length, 1);
    for (let count = 300; count <= 1000; count += 100) {
      await ui.value.loadMore();
      assert.equal(ui.render().records.length, count);
      assert.equal(net.calls.length, 1, 'already-loaded records do not request the server');
    }
    const next = ui.value.loadMore();
    assert.equal(net.calls.length, 2);
    assert.equal(new URL(net.calls[1].url, 'https://finance.example').searchParams.get('after'), 'after-1000');
    net.calls[1].resolve(page(Array.from({ length: 5 }, (_, index) => `record-${index + 1000}`), null, 1005)); await next;
    const finished = ui.render();
    assert.equal(finished.records.length, 1005);
    assert.equal(finished.loadedCount, 1005);
    assert.equal(finished.hasMore, false);
    assert.equal(new Set(finished.records.map(getId)).size, 1005);
  } finally { net.restore(); }
});

test('Complete cached batches still reveal through the sentinel with no server cursor or extra request', async () => {
  const net = network(), previous = global.IntersectionObserver;
  let intersect;
  global.IntersectionObserver = class { constructor(callback) { intersect = callback; } observe() {} disconnect() {} };
  try {
    const ui = harness(net);
    ui.render(); net.calls[0].resolve(page(Array.from({ length: 250 }, (_, index) => String(index)))); await tick();
    const first = ui.render();
    assert.equal(first.next, null);
    assert.equal(first.hasMore, true);
    first.scrollRef.current = { scrollTo() {} }; first.sentinelRef.current = {};
    ui.render();
    intersect([{ isIntersecting: true }]); await tick();
    assert.equal(ui.render().records.length, 200);
    await ui.value.loadMore();
    assert.equal(ui.render().records.length, 250);
    assert.equal(ui.value.hasMore, false);
    assert.equal(net.calls.length, 1);
  } finally { net.restore(); global.IntersectionObserver = previous; }
});

test('Exports include all 1,005 matches while only 100 are rendered and the first 1,000 stay loaded', async () => {
  const net = network();
  try {
    const ui = harness(net);
    ui.render(); net.calls[0].resolve(page(Array.from({ length: 1000 }, (_, index) => String(index)), 'after-1000', 1005)); await tick();
    const first = ui.render(), exported = first.exportAll(); await tick();
    net.calls[1].resolve(page(Array.from({ length: 5 }, (_, index) => String(index + 1000)), null, 1005));
    assert.equal((await exported).length, 1005);
    assert.equal(ui.render().records.length, 100);
    assert.equal(ui.value.loadedCount, 1000);
    assert.equal(net.calls.length, 2);
  } finally { net.restore(); }
});

test('Cursor duplicates and incomplete exports fail rather than silently showing partial financial records', async () => {
  const net = network();
  try {
    const ui = harness(net);
    ui.render(); net.calls[0].resolve(page(['one'], 'cursor-one', 2)); await tick();
    const more = ui.render().loadMore();
    net.calls[1].resolve(page(['one'], null, 2)); await more;
    assert.equal(ui.render().moreError, true);
    assert.deepEqual(ui.value.records, [{ id: 'one' }]);
    await assert.rejects(ui.value.exportAll(), /changed/);
    ui.render('/api/sidebar?kind=journal&key=1'); net.calls[2].resolve(page(['only'], null, 2)); await tick();
    await assert.rejects(ui.render().exportAll(), /incomplete/);
  } finally { net.restore(); }
});

test('Closing a drawer stops an export from completing after its cached network read finishes', async () => {
  const net = network();
  try {
    const ui = harness(net);
    ui.render(); net.calls[0].resolve(page(['one'], 'cursor-one', 2)); await tick();
    const exported = ui.render().exportAll(); await tick();
    ui.unmount();
    net.calls[1].resolve(page(['two'], null, 2));
    await assert.rejects(exported, /sidebar changed/);
  } finally { net.restore(); }
});

test('The shared export action guards rapid clicks synchronously and reports its loading state', async () => {
  const net = network(), downloads = [];
  try {
    const ui = harness(net);
    ui.render(); net.calls[0].resolve(page(['one'], 'cursor-one', 2)); await tick();
    const ready = ui.render(), exporting = ready.exportRecords(records => downloads.push(records));
    await ready.exportRecords(() => { throw new Error('Duplicate callback'); });
    assert.equal(ui.render().exporting, true);
    await tick();
    assert.equal(net.calls.length, 2);
    net.calls[1].resolve(page(['two'], null, 2)); await exporting;
    assert.deepEqual(downloads.map(records => records.map(getId)), [['one', 'two']]);
    assert.equal(ui.render().exporting, false);
    assert.equal(ui.value.exportError, false);
  } finally { net.restore(); }
});

test('Export failures are consumed, shown in the footer and cleared for a different scope', async () => {
  const net = network();
  try {
    const ui = harness(net);
    ui.render(); net.calls[0].resolve(page(['one'], 'cursor-one', 2)); await tick();
    const exporting = ui.render().exportRecords(() => { throw new Error('Must not download'); }); await tick();
    net.calls[1].reject(new Error('offline')); await exporting;
    assert.equal(ui.render().exporting, false);
    assert.equal(ui.value.exportError, true);
    const React = require('react'), { renderToStaticMarkup } = require('react-dom/server');
    const { SidebarRecordsFooter } = load(path.join(__dirname, 'SidebarRecords.tsx'));
    assert.match(renderToStaticMarkup(React.createElement(SidebarRecordsFooter, { state: ui.value })), /export could not be downloaded/);
    ui.render('/api/sidebar?kind=journal&entry=2');
    assert.equal(ui.render().exportError, false);
    net.calls[2].resolve(page(['new'])); await tick();
  } finally { net.restore(); }
});

test('An old export cannot download, show errors or clear the guard of a newer running export', async () => {
  const net = network(), downloads = [];
  try {
    const ui = harness(net);
    ui.render(); net.calls[0].resolve(page(['old'], 'old-next', 2)); await tick();
    const oldExport = ui.render().exportRecords(records => downloads.push(records)); await tick();
    ui.render('/api/sidebar?kind=journal&entry=2');
    net.calls[2].resolve(page(['new'], 'new-next', 2)); await tick();
    const freshExport = ui.render().exportRecords(records => downloads.push(records)); await tick();
    assert.equal(net.calls.length, 4);
    net.calls[1].reject(new Error('old request failed')); await oldExport;
    assert.equal(ui.render().exporting, true);
    assert.equal(ui.value.exportError, false);
    await ui.value.exportRecords(() => { throw new Error('Duplicate callback'); });
    assert.equal(net.calls.length, 4);
    net.calls[3].resolve(page(['new-two'], null, 2)); await freshExport;
    assert.deepEqual(downloads.map(records => records.map(getId)), [['new', 'new-two']]);
    assert.equal(ui.render().exporting, false);
  } finally { net.restore(); }
});

test('Filter changes merge the live URL so search blur and another control never overwrite each other', () => {
  const previous = global.window;
  global.window = { location: new URL('https://finance.example/trial-balance?detailAccount=112.100&detailQuery=old') };
  try {
    const { useSidebarFilters } = load(path.join(__dirname, 'useSidebarRecords.ts'), {
      react: {}, './ReportData': {},
      './useDrawerUrl': { useDrawerUrl: () => ({ params: global.window.location.searchParams,
        update: values => { for (const [key, value] of Object.entries(values)) if (value == null || value === '') global.window.location.searchParams.delete(key); else global.window.location.searchParams.set(key, value); } }) },
    });
    const original = useSidebarFilters();
    original.setFilters({ query: 'new' }); original.setFilters({ side: 'credit' });
    assert.equal(global.window.location.searchParams.get('detailQuery'), 'new');
    assert.equal(global.window.location.searchParams.get('detailSide'), 'credit');
    assert.equal(global.window.location.searchParams.get('detailAccount'), '112.100');
    original.setFilters({ ...EMPTY_SIDEBAR_FILTERS });
    assert.equal(useSidebarFilters().filtered, false);
    assert.equal(global.window.location.searchParams.get('detailAccount'), '112.100');
  } finally { global.window = previous; }
});

test('Wrapped filter controls measure their actual height for sticky table headers and clean up', () => {
  const previous = global.ResizeObserver, changes = [], cleanups = [];
  let height = 66, resized;
  const scroll = { style: { setProperty: (key, value) => changes.push([key, value]), removeProperty: key => changes.push(['remove', key]) } };
  const element = { closest: () => scroll, getBoundingClientRect: () => ({ height }) };
  global.ResizeObserver = class { constructor(callback) { resized = callback; } observe(target) { assert.equal(target, element); } disconnect() { changes.push(['disconnect']); } };
  try {
    const React = require('react');
    const hooks = { ...React, useRef: () => ({ current: element }), useState: initial => [initial, () => {}], useEffect: effect => { cleanups.push(effect()); } };
    const { SidebarRecordFilters } = load(path.join(__dirname, 'SidebarRecords.tsx'), {
      react: hooks, './FilterControls': { FilterBar: 'div', SearchField: 'input' }, './SearchableSelect': { SearchableSelect: 'select' },
    });
    SidebarRecordFilters({ filters: EMPTY_SIDEBAR_FILTERS, onChange() {}, options: { months: [] } });
    assert.deepEqual(changes[0], ['--sidebar-filter-height', '66px']);
    height = 180; resized();
    assert.deepEqual(changes[1], ['--sidebar-filter-height', '180px']);
    cleanups.forEach(cleanup => cleanup?.());
    assert.deepEqual(changes.slice(-2), [['disconnect'], ['remove', '--sidebar-filter-height']]);
  } finally { global.ResizeObserver = previous; }
});

test('Review lines reuse existing details and only request subsequent cursors', async () => {
  const net = network();
  try {
    const ui = harness(net, '/api/reports/sidebar?kind=review', page(['a','b'], 'b', 3));
    assert.equal(ui.render().pending, false);
    await tick();
    assert.equal(net.calls.length, 0);
    const more = ui.render().loadMore();
    assert.equal(net.calls.length, 1);
    assert.match(net.calls[0].url, /after=b/);
    net.calls[0].resolve(page(['c'], null, 3));
    await more;
    assert.deepEqual(ui.render().records.map(getId), ['a','b','c']);
  } finally { net.restore(); }
});
