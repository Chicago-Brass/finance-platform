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
  assert.deepEqual(activity({ ...disposal, "Reference MTA for Returns": ["recReturn"] }).map(r => r.amount), [-38.13]);
});
test("exclude Purchasing additions, zero values and outside-year activity", () => {
  assert.deepEqual(activity({ "Line Source": "Purchasing" }), []);
  assert.deepEqual(activity({ "Original Cost (Main)": 0 }), []);
  assert.deepEqual(activity({ "Inventory Adjusted": "2025-12-31" }), []);
  assert.throws(() => activity({ Quantity: null }), /valuation/);
});
