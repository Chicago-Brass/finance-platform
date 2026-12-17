import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, releaseDate } from './plan.ts';
import { checkObservation, stockDelta } from './stock.ts';

const id = n => 'recSTKTEST' + String(n).padStart(7, '0');
const line = (n, overrides = {}) => ({
  id: id(n), po: id(0), quantity: 100, poCost: 10_000, stock: false,
  received: { date: '2026-10-02', quantity: 100 }, ...overrides,
});
const bill = (n, lines, gross, date = '2026-10-03', extra = {}) => ({
  id: id(n), date, lineIds: lines.map(l => l.id), gross, freight: 0, ...extra,
});
const pairs = plan => plan.events.flatMap(event => event.categories.flatMap(row => row.postings.map(p =>
  [row.ruleCode, p.debitAccount.number, p.creditAccount.number, p.amount])));
const raw = line(1);

test('Receipt first clears original GRNI when the bill posts at a different cost', () => {
  const plan = buildPlan([raw], [bill(20, [raw], 10_900, '2026-10-03', {
    allocations: [{ lineId: raw.id, quantity: 100, cents: 10_500 }], freight: 400,
  })]);
  assert.deepEqual(pairs(plan), [
    ['STK-02', '131.200', '211.200', '100.00'],
    ['STK-03A', '211.200', '131.200', '100.00'],
    ['STK-04A', '004.010', '211.100', '105.00'],
    ['STK-04A', '922.000', '211.100', '4.00'],
  ]);
});

test('Invoice first and same-day dates produce one AP accrual and no GRNI', () => {
  for (const date of ['2026-10-01', '2026-10-02']) {
    const plan = buildPlan([raw], [bill(20, [raw], 10_000, date)]);
    assert.deepEqual(pairs(plan), [['STK-04A', '004.010', '211.100', '100.00']]);
  }
});

test('Receipts and bills carry their vendor names and branch into every journal', () => {
  const received = line(1, { branch: 'Milwaukee', name: 'Item 10', vendorNames: ['OPS Vendor'] });
  const invoice = bill(20, [received], 10_000, '2026-10-03', { vendorNames: ['FIN Vendor'] });
  const { events } = buildPlan([received], [invoice]);
  const [receipt, entry] = events;
  assert.equal(receipt.source.recordName, 'Item 10');
  assert.deepEqual(receipt.categories[0].display.vendorNames, ['OPS Vendor']);
  assert.deepEqual(entry.categories.map(row => row.display.vendorNames), [['FIN Vendor'], ['FIN Vendor']]);
  assert.ok(events.every(event => event.categories.every(row =>
    row.postings.every(posting => posting.branch === 'Milwaukee'))));
});

test('A partial invoice before receipt prevents any GRNI', () => {
  const plan = buildPlan([raw], [bill(20, [raw], 6_700, '2026-10-01'), bill(21, [raw], 3_300)]);
  assert.deepEqual(pairs(plan), [
    ['STK-04A', '004.010', '211.100', '67.00'],
    ['STK-04A', '004.010', '211.100', '33.00'],
  ]);
});

test('A later bill uses the original posted receipt and the actual remaining GRNI', () => {
  const earlier = bill(20, [raw], 5_000, '2026-10-03');
  const later = bill(21, [raw], 5_000, '2026-10-04');
  const posted = {
    receipts: new Map([[raw.id, { cents: 5_000, date: raw.received.date, branch: 'Chicago' }]]),
    releases: new Map([[earlier.id, [{ line: raw.id, cents: 3_000, rule: 'STK-03A' }]]]),
  };
  const plan = buildPlan([raw], [earlier, later], posted);
  assert.deepEqual(pairs(plan), [
    ['STK-04A', '004.010', '211.100', '50.00'],
    ['STK-03A', '211.200', '131.200', '20.00'],
    ['STK-04A', '004.010', '211.100', '50.00'],
  ]);
  assert.equal(plan.events[1].categories[0].postings[0].branch, 'Chicago');
});

test('A cutover clears only an opening receipt already recorded in the ledger', () => {
  const later = bill(20, [raw], 10_000, '2026-10-04');
  const after = '2026-10-03';
  assert.deepEqual(pairs(buildPlan([raw], [later], undefined, after)),
    [['STK-04A', '004.010', '211.100', '100.00']]);
  const posted = { receipts: new Map([[raw.id, { cents: 10_000, date: raw.received.date }]]), releases: new Map() };
  assert.deepEqual(pairs(buildPlan([raw], [later], posted, after)), [
    ['STK-03A', '211.200', '131.200', '100.00'],
    ['STK-04A', '004.010', '211.100', '100.00'],
  ]);
});

test('One mixed bill clears both receipt balances and credits total AP once', () => {
  const stock = line(2, { stock: true, poCost: 5000 });
  const plan = buildPlan([raw, stock], [bill(20, [raw, stock], 15_000)]);
  assert.deepEqual(pairs(plan), [
    ['STK-02', '131.200', '211.200', '100.00'],
    ['STK-02', '131.200', '211.200', '50.00'],
    ['STK-03A', '211.200', '131.200', '100.00'],
    ['STK-03B', '211.200', '131.200', '50.00'],
    ['STK-04A', '004.010', '211.100', '100.00'],
    ['STK-04B', '131.300', '211.100', '50.00'],
  ]);
});

test('Exact later balance identifies remaining goods on a fully reconciled PO', () => {
  const other = line(2, { poCost: 3_300, received: { date: '2026-10-04', quantity: 100 }, poExtras: 1_500 });
  const first = line(1, { poExtras: 1500 });
  const plan = buildPlan([first, other], [bill(20, [first, other], 11_500, '2026-10-01'), bill(21, [first, other], 3_300)]);
  assert.deepEqual(pairs(plan), [
    ['STK-04A', '004.010', '211.100', '115.00'],
    ['STK-04A', '004.010', '211.100', '33.00'],
  ]);
  assert.equal(plan.issues.length, 0);
});

test('Unknown mixed inventory allocation does not assign or duplicate an AP journal', () => {
  const stock = line(2, { stock: true, poCost: 10_000 });
  const plan = buildPlan([raw, stock], [bill(20, [raw, stock], 5_000)]);
  assert.equal(plan.events.some(e => e.invoiceRecordId), false);
  assert.deepEqual(plan.issues.map(e => e.kind), ['bill']);
});

test('Stock consumption posts only each delta and restores the recorded issue cost', () => {
  const date = '2026-10-03';
  const first = { line: raw, date, ordered: 100, available: 80, assignmentQuantities: [20], expectedVersion: 0 };
  checkObservation(first);
  const original = { quantity: 100, cents: 997 };
  const two = stockDelta(first, { ordered: 100, available: 100, version: 0, date }, original, []);
  const next = { ...first, available: 50, expectedVersion: 1 };
  const three = stockDelta(next, { ordered: 100, available: 80, version: 1, date }, original, [two]);
  const returnTwo = stockDelta({ ...next, available: 70, expectedVersion: 2 },
    { ordered: 100, available: 50, version: 2, date }, original, [two, three]);
  assert.deepEqual([two, three, returnTwo], [{ quantity: 20, cents: 199 }, { quantity: 30, cents: 299 }, { quantity: -20, cents: 199 }]);
  assert.throws(() => stockDelta(first, { ordered: 100, available: 80, version: 1, date }, original, [two]), /snapshot version/);
  assert.throws(() => checkObservation({ ...first, assignmentQuantities: [] }), /raw customer assignments/);
});

test('a received date accrues the full PO line and splits actual invoice cost by MTA units', () => {
  const mixed = line(1, { customerQuantity: 40, received: { date: '2026-10-02', quantity: 50 } });
  const invoice = bill(20, [mixed], 11_000, '2026-10-03', {
    allocations: [{ lineId: mixed.id, quantity: 100, cents: 11_000 }],
  });
  const plan = buildPlan([mixed], [invoice]);
  assert.deepEqual(pairs(plan), [
    ['STK-02', '131.200', '211.200', '100.00'],
    ['STK-03A', '211.200', '131.200', '40.00'],
    ['STK-03B', '211.200', '131.200', '60.00'],
    ['STK-04A', '004.010', '211.100', '44.00'],
    ['STK-04B', '131.300', '211.100', '66.00'],
  ]);
  assert.deepEqual(plan.costs, [
    { bill: invoice.id, line: mixed.id, quantity: 40, cents: 4400, stock: false },
    { bill: invoice.id, line: mixed.id, quantity: 60, cents: 6600, stock: true },
  ]);
});

test('partial mixed bills need evidence of the customer units on that bill', () => {
  const mixed = line(1, { customerQuantity: 40 });
  const first = bill(20, [mixed], 5_000);
  const second = bill(21, [mixed], 5_000, '2026-10-04');
  const ambiguous = buildPlan([mixed], [first, second]);
  assert.equal(ambiguous.events.filter(row => row.invoiceRecordId).length, 0);
  assert.ok(ambiguous.issues.every(issue => issue.kind === 'bill'));
  const proved = buildPlan([mixed], [{ ...first, allocations: [
    { lineId: mixed.id, quantity: 50, customerQuantity: 40, cents: 5000 },
  ] }, second]);
  assert.deepEqual(pairs(proved).filter(([rule]) => rule.startsWith('STK-04')), [
    ['STK-04A', '004.010', '211.100', '40.00'],
    ['STK-04B', '131.300', '211.100', '10.00'],
    ['STK-04B', '131.300', '211.100', '50.00'],
  ]);
});

test('a small invoice clears every received line of its PO once, without touching other POs', () => {
  const other = line(2, { poCost: 5000 });
  const later = line(3, { received: { date: '2026-10-04', quantity: 100 } });
  const unrelated = line(4, { po: id(8) });
  const plan = buildPlan([raw, other, later, unrelated], [bill(20, [raw], 1000), bill(21, [raw], 9000, '2026-10-05')]);
  assert.deepEqual(pairs(plan).filter(([code]) => code.startsWith('STK-03')).map(row => row[3]), ['100.00', '50.00']);
  assert.equal(pairs(plan).filter(([code]) => code === 'STK-02').length, 3);
  assert.deepEqual(pairs(plan).filter(([code]) => code.startsWith('STK-04')).map(row => row[3]), ['10.00', '90.00']);
});

test('a linked invoice outside AP posting scope blocks a new receipt', () => {
  assert.deepEqual(buildPlan([{ ...raw, linkedInvoice: true }], []).events, []);
});

test('Late entry of an earlier bill clears booked receipts on the receipt date only once', () => {
  const lines = [raw, line(2), line(3), line(4)];
  const invoice = bill(20, lines, 40000, '2026-10-01');
  const posted = { receipts: new Map(lines.map(l => [l.id, { cents: l.poCost, date: l.received.date, branch: 'Chicago' }])), releases: new Map() };
  const [event] = buildPlan(lines, [invoice], posted, invoice.date).events;
  assert.equal(event.entryDate, invoice.date);
  assert.equal(releaseDate(event, posted), '2026-10-02');
  assert.deepEqual(event.categories.map(row => row.ruleCode), ['STK-03A', 'STK-04A']);
  assert.deepEqual(event.categories[0].postings.map(row => [row.sourceRecordIds[0], row.amount, row.branch]),
    lines.map(l => [l.id, '100.00', 'Chicago']));
  posted.releases.set(invoice.id, lines.map(l => ({ line: l.id, cents: l.poCost, rule: 'STK-03A' })));
  assert.deepEqual(buildPlan(lines, [invoice, bill(21, lines, 100)], posted).events.flatMap(e => e.categories.map(c => c.ruleCode)),
    ['STK-04A', 'STK-04A']);
  assert.throws(() => buildPlan([{ ...raw, received: undefined }, ...lines.slice(1)], [invoice], posted), /receipt date/);
  posted.receipts.get(lines[0].id).date = '2026-10-03';
  assert.throws(() => releaseDate(event, posted), /different accounting dates/);
});

test('Bill before delivery creates no release unless a real receipt was posted', () => {
  const invoice = bill(20, [raw], 10000, '2026-10-01');
  const plan = buildPlan([raw], [invoice], { receipts: new Map(), releases: new Map() });
  assert.deepEqual(pairs(plan), [['STK-04A', '004.010', '211.100', '100.00']]);
});

test('Freight retains the unique PO references without claiming merchandise units', () => {
  for (const stock of [false, true]) {
    const lines = [line(1, { stock, finPo: id(40) }), line(2, { stock, finPo: id(40) })];
    const invoice = bill(20, lines, 4154, '2026-10-01', { freight: 4154 });
    const plan = buildPlan(lines, [invoice]);
    const posting = plan.events.flatMap(e => e.categories.flatMap(c => c.postings))
      .find(p => p.debitAccount.number === '922.000');
    assert.deepEqual(posting.poRecordIds, [id(40)]);
    assert.equal(posting.sourceRecordIds, undefined);
    assert.equal(posting.branch, 'Overhead');
    assert.equal(posting.amount, '41.54');
    assert.equal(posting.creditAccount.number, '211.100');
  }
});
