import test from "node:test";
import assert from "node:assert/strict";
import { calculateCommitments, withdrawnOrders } from "./commitments.ts";

const id = n => 'recSTKTEST' + String(n).padStart(7, '0');
const po = fields => ({ id: id(0), fields: {
  fldHPzffArRiUOPQq: "Standard PO", fld2Hl3xfBE8uEvgj: "Confirmed", fldnOBGoogIDSpfOZ: "2026-12-12",
  fldwQapzS10261spQ: [id(1), id(2)], ...fields,
}});
const line = (n, fields) => ({ id: id(n), fields: {
  fld7nm9bfocUuT8td: [id(0)], fldRazqEU2g0dMr07: "Standard Item", fldMSFjEYFAPyvdFm: 10,
  fldEMUpFMD4XupgTv: 20, fldob6YNdYhSm7uUu: 0.01, ...fields,
}});
const mta = (n, qty, days, type = "Standard Transaction") => ({ id: id(n), fields: {
  fldHZ8qlXNldUYKLl: qty, fld3wDEBWG7ajWbxv: [id(n + 20)], fldQs9wL3mtaXSDC6: [type],
  ...(days && { fldfWjX1n4PIDUiV2: days }),
}});
const lines = [line(1, { fldzO8j3mmHX4Nu8l: [id(5), id(6)], fldVXGVkQpgSK6M1G: id(5) }), line(2)];
const asOf = "2026-12-16";
const calculate = (orders, lines, mtas = [], date = asOf) => calculateCommitments(orders, lines, mtas, date);

test("a confirmed PO commits every ordered unit, and shipment releases those units at PO cost", () => {
  const mtas = [mta(5, 2, ["2026-12-15"]), mta(6, 2, ["2026-12-18"])];
  assert.deepEqual(calculate([po()], lines, mtas), {
    candidates: [{ id: id(0), date: "2026-12-12", asOf, cents: 40002, quantity: 200, shippedCents: 4000, shippedQuantity: 20 }],
    held: [],
  });
  assert.equal(calculate([po()], lines, mtas, "2026-12-18").candidates[0].shippedQuantity, 40);
});

test("stock is committed and return MTAs never release it; received POs keep their confirmation date", () => {
  const returns = [line(1, { fldzO8j3mmHX4Nu8l: id(5) }), line(2)];
  assert.deepEqual(calculate([po({ fld2Hl3xfBE8uEvgj: "Fully Received" })], returns, [mta(5, 2, undefined, "Return Transaction")]), {
    candidates: [{ id: id(0), date: "2026-12-12", asOf, cents: 40002, quantity: 200, shippedCents: 0, shippedQuantity: 0 }],
    held: [],
  });
});

test("missing or conflicting allocation evidence holds the whole PO", () => {
  for (const [sourceLines, mtas] of [
    [[lines[0]], []],
    [lines, [mta(5, 2)]],
    [[lines[0], line(2, { fldzO8j3mmHX4Nu8l: id(5) })], [mta(5, 2, [asOf]), mta(6, 2)]],
    [lines, [mta(5, 2, ["2026-12-14", "2026-12-15"]), mta(6, 2)]],
    [[line(1, { fldvzstom7nrfI7F7: [id(3)] }), lines[1]], []],
    [[line(1, { fldzO8j3mmHX4Nu8l: [id(5)], fldvzstom7nrfI7F7: [id(3), id(4)] }), lines[1]], [mta(5, 2)]],
  ]) {
    assert.deepEqual(calculate([po()], sourceLines, mtas), { candidates: [], held: [id(0)] });
  }
});

test("unconfirmed, cancelled and return POs do not create commitments", () => {
  for (const fields of [{ fldnOBGoogIDSpfOZ: "" }, { fld2Hl3xfBE8uEvgj: "Cancelled" }, { fldHPzffArRiUOPQq: "Return PO" }]) {
    assert.deepEqual(calculate([po(fields)], lines), { candidates: [], held: [] });
  }
});

test('shipment releases are capped by the ordered units on each line', () => {
  const [row] = calculate([po()], lines, [mta(5, 8, [asOf]), mta(6, 3, [asOf])]).candidates;
  assert.equal(row.shippedQuantity, 100);
  assert.equal(row.shippedCents, 20001);
});

test('unassigned stock with a missing transaction formula uses raw PO cost and rounds once', () => {
  const stock = line(1, { fldRazqEU2g0dMr07: 'ERROR', fldMSFjEYFAPyvdFm: 0.5, fldEMUpFMD4XupgTv: 127.35 });
  const [row] = calculate([po({ fldwQapzS10261spQ: [stock.id] })], [stock]).candidates;
  assert.equal(row.cents, 6369);
  assert.equal(row.shippedCents, 0);
});

test("only explicit withdrawal or cancellation clears a prior commitment", () => {
  for (const status of ["Sent, Not Confirmed", "Cancelled"])
    assert.deepEqual(withdrawnOrders([po({ fld2Hl3xfBE8uEvgj: status })]), [id(0)]);
  assert.deepEqual(withdrawnOrders([po(), po({ fld2Hl3xfBE8uEvgj: undefined }), po({ fldwQapzS10261spQ: [] })]), []);
});

test("held commitments include a safe per-order reason without changing the preview or posting partial totals", () => {
  const holds = [];
  const result = calculateCommitments([po()], lines, [mta(5, 0, ["2026-12-15"]), mta(6, 2)], asOf,
    (source, reason) => holds.push([source, reason]));
  assert.deepEqual(holds, [[id(0), "A linked customer MTA has no verifiable quantity."]]);
  assert.deepEqual(result, { candidates: [], held: [id(0)] });
});

test("missing unit costs and missing transaction links are distinct maintenance issues", () => {
  const reasons = [];
  const held = (_, reason) => reasons.push(reason);
  calculateCommitments([po()], [line(1, { fldEMUpFMD4XupgTv: undefined }), lines[1]], [], asOf, held);
  const missing = mta(5, 1, ["2026-12-15"]);
  delete missing.fields.fld3wDEBWG7ajWbxv;
  calculateCommitments([po()], lines, [missing, mta(6, 2)], asOf, held);
  assert.deepEqual(reasons, ["The original PO line cost is missing or invalid.",
    "A linked customer MTA must have exactly one transaction."]);
});

test("known non-standard PO types retire a previous commitment without treating missing type as withdrawn", () => {
  for (const type of ["Replacement PO", "Display PO", "Return PO"])
    assert.deepEqual(withdrawnOrders([po({ fldHPzffArRiUOPQq: type })]), [id(0)]);
  assert.deepEqual(withdrawnOrders([po({ fldHPzffArRiUOPQq: undefined })]), []);
});

test("a verified unpriced split never duplicates original units or rounding", () => {
  const original = { fldO4j2lDldc7G7GJ: [id(7)], fldpkCYUeVKm10Hqh: 10, fldzO8j3mmHX4Nu8l: [id(5)] };
  const split = { fldO4j2lDldc7G7GJ: [id(7)], fldpkCYUeVKm10Hqh: 0, fld1BrGdejEp3RBAm: true,
    fldEMUpFMD4XupgTv: undefined, fldMSFjEYFAPyvdFm: 4 };
  const run = (changes = {}, parent = {}) => calculate([po()], [line(1, { ...original, ...parent }),
    line(2, { ...split, ...changes })], [mta(5, 10)]);
  assert.deepEqual(run().candidates, [{ id: id(0), date: "2026-12-12", asOf, cents: 20001, quantity: 100,
    shippedQuantity: 0, shippedCents: 0 }]);
  for (const change of [{ fld1BrGdejEp3RBAm: false }, { fldO4j2lDldc7G7GJ: [id(8)] },
      { fldzO8j3mmHX4Nu8l: [id(5)] }, { fldob6YNdYhSm7uUu: -0.01 }])
    assert.deepEqual(run(change).held, [id(0)]);
  assert.deepEqual(run({}, { fldpkCYUeVKm10Hqh: 6 }).held, [id(0)]);
});

test("a zero-cost shipped item without a transaction releases units only", () => {
  const empty = mta(5, 1, [asOf]);
  delete empty.fields.fld3wDEBWG7ajWbxv;
  const free = line(1, { fldzO8j3mmHX4Nu8l: [id(5)], fldEMUpFMD4XupgTv: 0, fldob6YNdYhSm7uUu: 0 });
  const run = () => calculate([po()], [free, lines[1]], [empty]);
  assert.equal(run().candidates[0].shippedQuantity, 10);
  assert.equal(run().candidates[0].shippedCents, 0);
  empty.fields.fld3wDEBWG7ajWbxv = [id(6), id(7)];
  assert.deepEqual(run().held, [id(0)]);
});

test("retire only dated, unreversed warehouse disposals without counting them as shipments", () => {
  const disposed = { fldPabsQCU720JJA8: true, fldpPlEQAO5pAQ2xY: asOf };
  const run = (extra = {}, day = asOf) => calculate([po()], [line(1, { ...disposed, ...extra }), line(2)],
    [mta(5, 2, [asOf])], day).candidates[0];
  assert.deepEqual(run(), { id: id(0), date: "2026-12-12", asOf, quantity: 100, cents: 20001,
    shippedQuantity: 0, shippedCents: 0 });
  assert.equal(run({}, "2026-12-15").cents, 40002);
  for (const fields of [{ fldPabsQCU720JJA8: false }, { fldpPlEQAO5pAQ2xY: undefined },
    { fldpPlEQAO5pAQ2xY: "2026-12-11" }, { fldXO0mOsft92BcAA: true }]) assert.equal(run(fields).cents, 40002);
  assert.equal(run({ fldzO8j3mmHX4Nu8l: [id(5)] }).shippedQuantity, 20);
});
