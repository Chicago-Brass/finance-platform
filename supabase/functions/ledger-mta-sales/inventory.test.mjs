import test from "node:test";
import assert from "node:assert/strict";
import { inventoryActivity } from "./inventory.mjs";

const activity = fields => inventoryActivity({ id: "rec00000000000001", fields: {
  Quantity: 31, "Original Cost (Main)": 1.23, "Line Source": "Inventory Adjustment",
  "Inventory Adjusted": "2026-06-01", ...fields,
} });
const disposal = { "Dispose Stock": true, "Stock Disposed Date": "2026-07-01" };

test("dedicated adjustment uses full quantity and keeps subsequent disposal separate", () => {
  assert.deepEqual(activity(disposal).map(r => [r.event_date,r.amount]), [["2026-06-01",-38.13],["2026-07-01",38.13]]);
});
test("linked returns never create a second inventory adjustment", () => {
  const linked = { "Reference MTA for Returns": ["recReturn"] };
  assert.deepEqual(activity(linked), []);
  assert.deepEqual(activity({ ...disposal, ...linked }), []);
  assert.equal(activity({ "Reference MTA for Returns": [] })[0].amount, -38.13);
});
test("prior-year additions still allow a current warehouse disposal", () => {
  assert.deepEqual(activity({ ...disposal, "Inventory Adjusted": "2025-04-25" }).map(r => r.amount), [38.13]);
});
test("exclude Purchasing additions, zero values and outside-year activity", () => {
  assert.deepEqual(activity({ "Line Source": "Purchasing" }), []);
  assert.deepEqual(activity({ "Original Cost (Main)": 0 }), []);
  assert.deepEqual(activity({ "Inventory Adjusted": "2025-12-31" }), []);
  assert.throws(() => activity({ Quantity: null }), /valuation/);
});

test("count direction follows Adjustment Context independently of quantity sign", () => {
  for (const Quantity of [31, -31]) {
    assert.deepEqual(activity({ Quantity, "Adjustment Context": "Shortage" }).map(r => [r.kind, r.amount]), [["out", 38.13]]);
    assert.deepEqual(activity({ Quantity, "Adjustment Context": "Overage" }).map(r => [r.kind, r.amount]), [["in", -38.13]]);
  }
});

test("direct return transactions are excluded even without an MTA link", async t => {
  const { readDeliveredInventory } = await import("./inventory.mjs");
  const fields = { "Line Source": "Inventory Adjustment", "Inventory Adjusted": "2026-07-01",
    Quantity: 1, "Original Cost (Main)": 2, "Adjustment Context": "Overage" };
  const pages = [
    [{ id: "a", fields: { ...fields, Transactions: ["r"] } }, { id: "b", fields }],
    [{ id: "r", fields: { "Transaction Type": "Return Transaction" } }],
  ];
  t.mock.method(globalThis, "fetch", async () => Response.json({ records: pages.shift() }));
  assert.deepEqual((await readDeliveredInventory("test")).map(row => row.source_id), ["b"]);
});

test("shortage plus disposal produces one outflow at the storage location", () => {
  for (const Quantity of [31, -31]) {
    const result = activity({ ...disposal, Quantity, Location: ["bin"], "Adjustment Context": "Shortage" });
    assert.deepEqual(result.map(r => [r.kind, r.event_date, r.amount, r.location]), [["out", "2026-07-01", 38.13, "bin"]]);
  }
});
