import test from "node:test";
import assert from "node:assert/strict";
import { calculateCommitments } from "./commitments.ts";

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

test("a confirmed PO commits only unique customer MTA units, and shipment releases those units at PO cost", () => {
  const mtas = [mta(5, 2, ["2026-12-15"]), mta(6, 2, ["2026-12-18"])];
  assert.deepEqual(calculate([po()], lines, mtas), {
    candidates: [{ id: id(0), date: "2026-12-12", asOf, cents: 8000, quantity: 40, shippedCents: 4000, shippedQuantity: 20 }],
    held: [],
  });
  assert.equal(calculate([po()], lines, mtas, "2026-12-18").candidates[0].shippedQuantity, 40);
});

test("stock and return MTAs have no committed value; received POs keep their confirmation date", () => {
  const returns = [line(1, { fldzO8j3mmHX4Nu8l: id(5) }), line(2)];
  assert.deepEqual(calculate([po({ fld2Hl3xfBE8uEvgj: "Fully Received" })], returns, [mta(5, 2, undefined, "Return Transaction")]), {
    candidates: [{ id: id(0), date: "2026-12-12", asOf, cents: 0, quantity: 0, shippedCents: 0, shippedQuantity: 0 }],
    held: [],
  });
});

test("missing or conflicting allocation evidence holds the whole PO", () => {
  for (const [sourceLines, mtas] of [
    [[lines[0]], []],
    [lines, [mta(5, 2)]],
    [lines, [mta(5, 8), mta(6, 3)]],
    [[lines[0], line(2, { fldzO8j3mmHX4Nu8l: id(5) })], [mta(5, 2), mta(6, 2)]],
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
