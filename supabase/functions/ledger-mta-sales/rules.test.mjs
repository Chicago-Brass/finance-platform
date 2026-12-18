import assert from "node:assert/strict";
import test from "node:test";
import { fields, salesMilestones } from "./rules.mjs";

const start = "2026-09-20";
const end = "2026-12-18";
function evaluate(overrides = {}) {
  const values = {
    converted: "2026-10-12", delivered: "2026-11-10", status: "Delivered",
    type: ["Standard Transaction"], amount: 100.125, branch: ["Chicago"], ...overrides,
  };
  return salesMilestones({
    id: "rec00000000000001",
    fields: Object.fromEntries(Object.entries(values).map(([key, value]) => [fields[key], value])),
  }, start, end);
}

test("conversion and delivery independently report the original extended price", () => {
  const rows = evaluate();
  assert.deepEqual(rows.map(row => [row.milestone, row.event_date, row.amount, row.branch]), [
    ["converted", "2026-10-12", 100.125, "Chicago"], ["delivered", "2026-11-10", 100.125, "Chicago"],
  ]);
});

test("delivery may land in a different reporting window than conversion", () => {
  assert.deepEqual(evaluate({ converted: "2026-07-01" }).map(row => row.milestone), ["delivered"]);
  assert.deepEqual(evaluate({ delivered: "2026-12-19" }).map(row => row.milestone), ["converted"]);
  assert.deepEqual(evaluate({ converted: "2026-12-19" }).map(row => row.milestone), ["delivered"]);
});

test("standard and replacement items qualify while displays and unknown types do not", () => {
  assert.equal(evaluate({ type: ["Replacement Transaction"] }).length, 2);
  for (const type of [[], ["Display Transaction"], ["Unknown Transaction"], ["Standard Transaction", "Display Transaction"]]) {
    assert.deepEqual(evaluate({ type }), []);
  }
});

test("delivery needs conversion and an Order or Delivered status", () => {
  assert.equal(evaluate({ status: "Order" }).length, 2);
  assert.deepEqual(evaluate({ status: "Quote" }).map(row => row.milestone), ["converted"]);
  assert.deepEqual(evaluate({ converted: null }), []);
});

test("zero is a recorded amount and multiple branches remain unassigned", () => {
  assert.deepEqual(evaluate({ amount: 0, branch: ["Chicago", "Milwaukee"] }).map(row => [row.amount, row.branch]), [
    [0, null], [0, null],
  ]);
});

test("returns reduce the two sales totals using their signed extended price", () => {
  const rows = evaluate({ type: ["Return Transaction"], amount: -125.37 });
  assert.deepEqual(rows.map(row => [row.milestone, row.amount]), [
    ["converted", -125.37], ["delivered", -125.37],
  ]);
  assert.deepEqual(evaluate({ type: ["Return Transaction"], amount: 0 }).map(row => row.amount), [0, 0]);
});
