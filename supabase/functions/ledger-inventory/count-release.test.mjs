import assert from "node:assert/strict";
import test from "node:test";
import { readCountRelease } from "./count-release.ts";
import { checkHistoricalOverage } from "./count-review.ts";

const id = i => "rec" + String(i).padStart(14, "0");
const count = { id: id(1), date: "2026-03-10", expectedCents: 27909 };
const request = { mtaId: id(2), deliveredOn: "2026-04-01", deliveredTenths: 10, releaseCents: 9303 };
function read(change = {}, override = {}, mirror = count.id) {
  const tables = {
    tbluu8xLl2sH5K6Bl: { fldyZuyA1aVuppuhW: true, fldHPzffArRiUOPQq: "Standard PO",
      fld2Hl3xfBE8uEvgj: "Inventory Adjustment", fldwQapzS10261spQ: [count.id] },
    tblWJa1fBZ5N3Gr2R: { fldzO8j3mmHX4Nu8l: [request.mtaId], fldvzstom7nrfI7F7: [id(5)] },
    tblwb6hTGQddUcwv3: { fldHZ8qlXNldUYKLl: 1, fld3wDEBWG7ajWbxv: [id(6)], fldQs9wL3mtaXSDC6: ["Standard Transaction"],
      fldfWjX1n4PIDUiV2: [request.deliveredOn], fldi8l7XV7d9Zng3b: [request.deliveredOn], fld6HHxBloaQyFyur: "Delivered",
      fldBDfEedYyxiSuI5: [id(7)], ...override },
    tblU59IITh1ncOA2w: { fldl2VLRmAYt4BqHX: mirror },
    tblm091Iu5d3IPfaK: { fldNmdGKqux8wKl54: [id(8)] },
    tblUvW4Rc0iDyptEe: { fldh4fyjBIOwUcFXz: ["Chicago"] },
  };
  const client = {
    async sourceField() { return "{field}"; },
    async querySourceRecords() { return { records: [{ id: count.id, fields: {
      fldayJNnIJ5RD6txl: "Overage", fldny3SKxnByse1Gr: count.date, fldgZAYnEEhJzv43v: "Inventory Adjustment",
      fldMSFjEYFAPyvdFm: 3, fldNAYy2DlwsLPxKg: 93.03, fldO4j2lDldc7G7GJ: [id(3)], fld7nm9bfocUuT8td: [id(4)],
      ...tables.tblWJa1fBZ5N3Gr2R,
    } }] }; },
    async readSourceRecords(_base, table, ids) { return ids.map(id => ({ id, fields: tables[table] })); },
  };
  return readCountRelease(client, client, count, { ...request, ...change });
}

test("release only delivered quantity at count cost and the customer's branch", async () => {
  const { event, move, next } = await read();
  assert.deepEqual(move, { quantity: 10, cents: 9303 });
  assert.deepEqual(next, { ordered: 30, available: 20, date: request.deliveredOn, version: 1 });
  const [category] = event.categories;
  assert.equal(category.ruleCode, "STK-05");
  const [p] = category.postings;
  assert.deepEqual([p.debitAccount.number, p.creditAccount.number, p.amount, p.branch], ["004.010", "131.300", "93.03", "Chicago"]);
  assert.deepEqual(p.sourceRecordIds, [count.id, request.mtaId]);
});

test("hold changes in delivery evidence, quantity, source, cancellation or amount", async () => {
  for (const change of [{ mtaId: id(9) }, { deliveredOn: count.date }, { deliveredTenths: 20 }, { releaseCents: 9302 }])
    await assert.rejects(read(change));
  for (const fields of [{ fld6HHxBloaQyFyur: "Ordered" }, { fldVMtfm2uyHPPKp8: "Approved - Delete off Schedule" },
    { fldfWjX1n4PIDUiV2: [] }, { fldQs9wL3mtaXSDC6: ["Return Transaction"] }, { fldHZ8qlXNldUYKLl: 4 }])
    await assert.rejects(read({}, fields));
  await assert.rejects(read({}, {}, id(9)));
});

test("release requires approved funding and no other stock activity", async () => {
  const { identity } = await read();
  const tx = (blocked, approved) => Object.assign(async sql => sql.join("").includes("as blocked")
    ? [{ blocked }] : approved ? [{ status: approved }] : [], { json: value => value });
  await assert.rejects(checkHistoricalOverage(tx(true, true), count.id, identity, true), /activity/);
  await assert.rejects(checkHistoricalOverage(tx(false, false), count.id, identity, true), /approved/);
  assert.equal(await checkHistoricalOverage(tx(false, "pending"), count.id, identity, true), "waiting");
  await checkHistoricalOverage(tx(false, "posted"), count.id, identity, true);
});
