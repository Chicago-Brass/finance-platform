import assert from "node:assert/strict";
import { test } from "node:test";
import { cancelledAssignment, currentStock, stockCheckDeadline } from "./stock-intake.ts";
import { stockDelta } from "./stock.ts";
import { readSecuringBranch } from "./customer-allocations.ts";
import { AirtableClient } from "../ledger-daily/airtable.ts";

test("a scheduled stock line can read Airtable after discovery without extending the dispatch deadline", async () => {
  const now = Date.now();
  const started = now - 10_000;
  const deadline = stockCheckDeadline(started, now);
  const read = new AirtableClient("fixture", deadline, async () => new Response("ok"), { readOnly: true });
  assert.equal(await (await read.fetch("https://example.invalid/stock")).text(), "ok");
  assert.equal(stockCheckDeadline(started, started + 80_000), started + 105_000);
});

const id = prefix => "rec" + prefix.repeat(14);
const line = { id: id("L"), po: id("P"), quantity: 100 };
const mta = id("M");
const raw = { id: line.id, fields: { fldzO8j3mmHX4Nu8l: [mta] } };
const schedule = {
  id: mta,
  fields: { fld3wDEBWG7ajWbxv: [id("T")], fldHZ8qlXNldUYKLl: 5, fldSRf9FdAFPc2rb1: "2026-12-15T18:00:00Z" },
};
const initial = { ordered: 100, available: 80, date: "2026-12-14", version: 1 };
const layer = { quantity: 100, cents: 10000 };

test("an edit to the raw Schedule quantity posts only the additional units", () => {
  const observation = currentStock(raw, [schedule], line, "2026-12-16", initial);
  assert.equal(observation.date, "2026-12-15");
  assert.equal(observation.available, 50);
  assert.deepEqual(stockDelta(observation, initial, layer, [{ quantity: 20, cents: 2000 }]),
    { quantity: 30, cents: 3000 });
});

test("approved cancellations restore available units while requests leave them allocated", () => {
  const baseline = { ...initial, available: 50 };
  for (const [decision, available] of [["Request - Leave on Schedule", 50], ["Approved - Leave on Schedule", 100]]) {
    const record = { ...schedule, fields: { ...schedule.fields, fldVMtfm2uyHPPKp8: decision } };
    assert.equal(currentStock(raw, [record], line, "2026-12-16", baseline).available, available);
  }
});

test("a direct cancellation uses the approved reciprocal record and returned units", () => {
  const ops = { id: line.id, fields: { fldUzdIRoms8NNaC3: true, fldRlZ44L2rxIIKVk: "2026-12-15T18:00:00Z",
    fldY9T0Qxah7Kx9iF: "2026-12-12", fldFqpyWo0yFpaaLV: [mta] } };
  const approval = { id: mta, fields: { fldVfOdtmRdNcb3ZF: "Success", fldbNdUePgPCsBhv5: "2026-12-15",
    fldLSLtphWsQ4lCea: "Approved - Leave on Schedule", fldWSOGLwjNYdoRdT: [line.id], fldrVecaSqvLq97NL: 2.5 } };
  assert.deepEqual(cancelledAssignment(ops, [approval]), { cancellation: mta, date: "2026-12-15", quantity: 25 });
  assert.equal(cancelledAssignment(ops, [{ ...approval, fields: { ...approval.fields, fldWSOGLwjNYdoRdT: [id("X")] } }]), undefined);
});

test("an unbilled receipt uses a single verified securing branch", async () => {
  const securing = id("S");
  let branches = ["Milwaukee"];
  const client = { async readSourceRecords(_base, table) {
    return table === "tblm091Iu5d3IPfaK"
      ? [{ id: id("T"), fields: { fldNmdGKqux8wKl54: [securing] } }]
      : [{ id: securing, fields: { fldh4fyjBIOwUcFXz: branches } }];
  } };
  assert.equal(await readSecuringBranch(client, raw, [schedule]), "Milwaukee");
  branches = ["Milwaukee", "Chicago"];
  assert.equal(await readSecuringBranch(client, raw, [schedule]), undefined);
});

test("an unsplit PO keeps original customer units outside the stock movement cost", () => {
  const base = { ordered: 100, available: 50, date: initial.date, version: 0 };
  const booked = { quantity: 50, cents: 1001 };
  const history = [];
  function change(available) {
    const move = stockDelta({ ...base, available, expectedVersion: base.version }, base, booked, history);
    if (move.quantity) {
      history.push(move);
      base.available = available;
      base.version++;
    }
    return move.cents;
  }
  assert.equal(change(50), 0);
  assert.equal(change(30), 400);
  assert.equal(change(30), 0);
  assert.equal(change(0), 601);
  assert.equal(change(30), 601);
  assert.equal(change(50), 400);
  assert.throws(() => change(60), /exceeds/);
});
