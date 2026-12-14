import assert from "node:assert/strict";
import test from "node:test";
import { applyClearingChanges, groupReconciliationLines, reconciliationGroupStatus, linkedInvoiceUrls, reconciliationTotals, statementCents } from "./model.ts";

test("invoice links use verified-shape FIN invoice record IDs without duplicates", () => {
  assert.deepEqual(linkedInvoiceUrls(["recA1234567890123", "recA1234567890123", "https://example.com/invoice"]),
    ["https://airtable.com/app0Q1UMEdUeWl538/tbldQXuqNEp8G5pfs/recA1234567890123"]);
  assert.deepEqual(linkedInvoiceUrls(), []);
});

test("statement balances use exact signed cents", () => {
  assert.equal(statementCents("52740.50"), 5274050);
  assert.equal(statementCents("-728.2"), -72820);
  for (const value of ["", "1.005", "1e2", "Infinity", "1000000000000"]) {
    assert.throws(() => statementCents(value), RangeError);
  }
});

test("only cleared lines contribute to the statement balance", () => {
  const session = { opening_cents: 4825000, ending_cents: 5274050, cleared: {
    deposit: { line_id: "1", amount_cents: 515832 },
  }};
  assert.deepEqual(reconciliationTotals(session), { balance: 5340832, difference: 66782, count: 1 });
  session.cleared.tax = { line_id: "2", amount_cents: -66782 };
  assert.deepEqual(reconciliationTotals(session), { balance: 5274050, difference: 0, count: 2 });
});

test("payment splits appear once while an unrelated line and the opposite movement stay separate", () => {
  const first = { line_id: "1", group_key: "payment/112.300/p/2026-10-14/-/credit", amount_cents: -38000 };
  const second = { ...first, line_id: "2", amount_cents: -50000 };
  const opposite = { ...first, line_id: "3", group_key: "payment/112.300/p/2026-10-14/-/debit", amount_cents: 88000 };
  const unlinked = { line_id: "4", amount_cents: -88000 };
  const groups = groupReconciliationLines([first, second, opposite, unlinked]);
  assert.deepEqual(groups.map(group => group.amount), [-88000, 88000, -88000]);
  assert.equal(reconciliationGroupStatus(groups[0], { 1: first }), "Partly cleared");
  assert.equal(reconciliationGroupStatus(groups[0], { 1: first, 2: second }), "Cleared");
  assert.equal(reconciliationGroupStatus(groups[1], { 1: first, 2: second }), "Outstanding");
  assert.deepEqual(reconciliationTotals({ opening_cents: 100000, ending_cents: 12000, cleared: { 1: first, 2: second } }),
    { balance: 12000, difference: 0, count: 1 });
});

test("queued clearing overlays a split and an undo without replacing confirmed rows", () => {
  const first = { line_id: "1", group_key: "split", amount_cents: 30000 };
  const second = { ...first, line_id: "2", amount_cents: 24000 };
  const third = { line_id: "3", amount_cents: -24000 };
  const fourth = { line_id: "4", amount_cents: 100000 };
  const [split, other] = groupReconciliationLines([first, second, third]);
  const saved = { 3: third, 4: fourth };
  const changes = new Map([[split.key, { group: split, cleared: true }], [other.key, { group: other, cleared: false }]]);
  assert.deepEqual(applyClearingChanges(saved, changes), { 1: first, 2: second, 4: fourth });
  assert.deepEqual(saved, { 3: third, 4: fourth });
  // A failed split drops its overlay while the independent undo is still queued.
  changes.delete(split.key);
  assert.deepEqual(applyClearingChanges(saved, changes), { 4: fourth });
});
