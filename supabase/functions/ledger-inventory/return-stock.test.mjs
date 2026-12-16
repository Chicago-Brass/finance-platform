import { test } from "node:test";
import assert from "node:assert/strict";
import { planReturnMovement, returnVendor } from "./return-stock.ts";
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

import { readReturnedStock } from "./returned-source.ts";

test("scheduled return checks verify both sources and ignore replay, reversal and ambiguous assignments", async () => {
  const customer = "rec" + "C".repeat(14), transaction = "rec" + "D".repeat(14);
  const mirror = "rec" + "E".repeat(14), item = "rec" + "F".repeat(14);
  const line = { fld4sfs4UIR8lVfy7: [mta], fldRxXa1h6rZ4QgYG: [item], fldLO5tEkjGPM9MT9: "Add To Stock",
    fldMSFjEYFAPyvdFm: 3, fldzO8j3mmHX4Nu8l: [customer], fldl2P3sBpVOGyjGR: "2026-10-04T17:00:00Z" };
  const assignment = { fldHZ8qlXNldUYKLl: 1, fld3wDEBWG7ajWbxv: [transaction] };
  const returned = { fld3wDEBWG7ajWbxv: [transaction], fld9Azgp37tOlRAGK: "Add To Stock", fldaGWW00TpeFLgRu: true,
    fldxMrPazbw0tt2jQ: [true], fldVGXv4qNnPqXclc: ["2026-10-01"], fldHZ8qlXNldUYKLl: -3, fldlYs4e6iXippxXG: [item],
    fldrlzQ7EQA7mPsmo: ["Vendor A"], fldx28wU5LKDuLskf: 4, fldRXVl0j8qUyuvMN: [mirror], fld9VswbI0f5FnIwR: ["Chicago"] };
  const rows = { [id]: line, [customer]: assignment, [mta]: returned,
    [transaction]: { fldZz3X8otDZ5yShV: "Return Transaction", fldaXDqn6jU5sHSdO: [mta] },
    [mirror]: { fldl2VLRmAYt4BqHX: id, fldiGhXnLJGTJ0pDC: [mta] } };
  const client = { readSourceRecords: async (_, __, ids) => ids.map(id => ({ id, fields: rows[id] })) };
  const read = previous => readReturnedStock(client, client, id, mta, date, previous);
  const issue = await read(0);
  assert.equal(issue.status, "ready");
  assert.deepEqual(issue.line.vendorNames, ["Vendor A"]);
  assert.deepEqual([issue.expectedCents, issue.line.assigned, issue.date], [1200, 10, "2026-10-04"]);
  assert.equal((await read(10)).status, "unchanged");
  assignment.fld6y1aBBKgwSppfu = "Approved - Delete off Schedule";
  assert.equal((await read(10)).line.assigned, 0);
  returned.fldaGWW00TpeFLgRu = false;
  assert.equal((await read(10)).status, "waiting");
  returned.fldaGWW00TpeFLgRu = true;
  assignment.fldBDfEedYyxiSuI5 = [mirror, item];
  assert.equal((await read(10)).status, "waiting");
  delete assignment.fldBDfEedYyxiSuI5;
  line.fldXO0mOsft92BcAA = true;
  assert.equal((await read(10)).status, "waiting");
});

test("return vendor matches posted identity even when the legacy plan lacks vendors", () => {
  const posted = ["Vendor A"];
  assert.deepEqual(returnVendor(posted, undefined, [" Vendor A "]), posted);
  assert.deepEqual(returnVendor(posted, [], posted), posted);
  assert.deepEqual(returnVendor(posted, posted), posted);
  assert.throws(() => returnVendor(null, [], posted), /vendor/);
  assert.throws(() => returnVendor([], [], []), /vendor/);
  assert.throws(() => returnVendor(posted, ["Vendor B"], posted), /vendor/);
  assert.throws(() => returnVendor(posted, [], ["Vendor B"]), /vendor/);
  assert.throws(() => returnVendor(["Vendor A", "Vendor B"]), /vendor/);
});
