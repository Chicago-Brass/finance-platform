import { test } from "node:test";
import assert from "node:assert/strict";
import { planReturnMovement } from "./return-stock.ts";
import { activeStockAssignments } from "./stock-intake.ts";

const mta = "rec" + "A".repeat(14), id = "rec" + "B".repeat(14);
const date = "2026-10-05";
const src = { mta, destinations: [id], quantity: 30, stockDebit: 1000, cogsCredit: 1000, postedOn: "2026-10-01" };
const row = { id, returnIds: [mta], quantity: 30, assigned: 10, disposed: false, hasPurchaseCost: false };

test("return cost issues once, exhausts to cents and reverses at issued cost", () => {
  const first = planReturnMovement(src, row, date);
  assert.deepEqual([first.rule, first.debit, first.credit, first.move.cents], ["STK-05", "004.010", "131.300", 333]);
  assert.equal(planReturnMovement(src, row, date, first.next, [first.move]), null);
  const second = planReturnMovement(src, { ...row, assigned: 30 }, date, first.next, [first.move]);
  assert.equal(second.move.cents, 667);
  const restore = planReturnMovement(src, { ...row, assigned: 0 }, date, second.next, [first.move, second.move]);
  assert.deepEqual([restore.rule, restore.debit, restore.credit, restore.move.cents], [
    "STK-06",
    "131.300",
    "004.010",
    1000,
  ]);
});
test("missing and conflicting evidence cannot produce a movement", () => {
  for (
    const other of [{ assigned: 31 }, { quantity: 40 }, { disposed: true }, { returnIds: [] }, {
      hasPurchaseCost: true,
    }]
  ) {
    assert.throws(() => planReturnMovement(src, { ...row, ...other }, date));
  }
  for (const other of [{ cogsCredit: 999 }, { destinations: [id, id] }, { postedOn: "2026-12-01" }]) {
    assert.throws(() => planReturnMovement({ ...src, ...other }, row, date));
  }
  assert.throws(() => planReturnMovement(src, row, date, undefined, [{ quantity: 10, cents: 333 }]));
});
test("either approved field removes the allocation, a request alone does not", () => {
  for (const key of ["fldVMtfm2uyHPPKp8", "fld6y1aBBKgwSppfu"]) {
    for (
      const [value, expected] of [["Approved - Leave on Schedule", 0], ["Approved - Delete off Schedule", 0], [
        "Request",
        10,
      ]]
    ) {
      const mtas = [{ id: mta, fields: { fldHZ8qlXNldUYKLl: 1, fld3wDEBWG7ajWbxv: [id], [key]: value } }];
      assert.equal(
        activeStockAssignments({ id, fields: { fldzO8j3mmHX4Nu8l: [mta] } }, new Map(mtas.map((x) => [x.id, x.fields])))
          .assigned,
        expected,
      );
    }
  }
});

test("a closed cancellation may lose its transaction, active assignments must still validate", () => {
  const line = { id, fields: { fldzO8j3mmHX4Nu8l: [mta] } };
  const fields = { fldHZ8qlXNldUYKLl: 2, fldVMtfm2uyHPPKp8: "Approved - Leave on Schedule" };
  const records = new Map([[mta, fields]]);
  assert.equal(activeStockAssignments(line, records).assigned, 0);
  fields.fldVMtfm2uyHPPKp8 = "Request";
  assert.throws(() => activeStockAssignments(line, records), /transaction/);
  assert.throws(() => activeStockAssignments(line, new Map()), /could not be read/);
  assert.throws(() => activeStockAssignments(line, records, new Set([mta])), /multiple PO lines/);
});

test("a replay cannot release more than the cost of the returned units", () => {
  const first = planReturnMovement(src, row, date);
  assert.throws(() => planReturnMovement(src, { ...row, assigned: 0 }, date, first.next,
    [{ quantity: 10, cents: 334 }]), /cost differs/);
});
