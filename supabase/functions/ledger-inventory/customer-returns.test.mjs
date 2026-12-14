import assert from "node:assert/strict";
import test from "node:test";
import { planCustomerReturn, RETURN_MTA_TABLE } from "./customer-returns.ts";

const rid = n => "rec" + String(n).padStart(14, "0");
const day = "2026-12-05";
const input = (outcome = "Add To Stock") => ({
  id: rid(1), transaction: rid(2), transactionType: "Return Transaction", item: rid(3),
  receivedDate: day, resolved: true, outcome, quantity: 15,
  originals: [{ id: rid(4), item: rid(3), shipmentDate: "2026-11-21", quantity: 30,
    costCents: 301, vendorNames: ["Test Vendor"], branch: "Chicago" }],
  destinations: [{ line: rid(5), handling: outcome, date: "2026-12-06",
    disposed: outcome === "For Disposal", vendorReturn: outcome === "Request Back to Vendor",
    ...(outcome === "Request Back to Vendor" && { returnPoStatus: "Fully Received" }) }],
});
const pairs = event => event.categories[0].postings.map(p => [p.debitAccount.number, p.creditAccount.number, p.amount]);
test("restock and vendor routing restore cost under the return MTA, using the final disposition date", () => {
  const stock = planCustomerReturn(input()).event;
  const vendor = planCustomerReturn(input("Request Back to Vendor")).event;
  assert.equal(stock.source.tableId, RETURN_MTA_TABLE);
  assert.equal(stock.entryDate, "2026-12-06");
  assert.equal(stock.categories[0].ruleCode, "STK-08");
  assert.equal(vendor.categories[0].ruleCode, "STK-09");
  assert.deepEqual(pairs(stock), [["131.300", "004.010", "1.51"]]);
  assert.deepEqual(pairs(vendor), [["131.400", "004.010", "1.51"]]);
});
test("customer disposal restores COGS and writes off stock in one journal", () => {
  const dispose = planCustomerReturn(input("For Disposal")).event;
  assert.equal(dispose.categories[0].ruleCode, "STK-10");
  assert.deepEqual(pairs(dispose), [["131.300", "004.010", "1.51"], ["009.102", "131.300", "1.51"]]);
});
test("restoring the remainder recovers exactly the original cost and over-returns are rejected", () => {
  const result = planCustomerReturn(input(), new Map([[rid(4), 15]]));
  assert.deepEqual(pairs(result.event), [["131.300", "004.010", "1.50"]]);
  assert.throws(() => planCustomerReturn(input(), new Map([[rid(4), 16]])), /exceed/);
});
test("multiple complete original MTAs preserve each branch and cost, while ambiguous partial leaves no journal", () => {
  const record = input();
  record.originals.push({ ...record.originals[0], id: rid(6), branch: "Milwaukee", costCents: 400 });
  assert.throws(() => planCustomerReturn(record), /allocated/);
  record.quantity = 60;
  const result = planCustomerReturn(record);
  assert.deepEqual(result.allocations.map(r => r.cents), [301, 400]);
  assert.deepEqual(result.event.categories[0].postings.map(r => r.branch), ["Chicago", "Milwaukee"]);
});
test("creation alone, unresolved receipt, no original shipment, and assumed disposal all fail", () => {
  assert.throws(() => planCustomerReturn({ ...input(), resolved: false }), /received, resolved/);
  assert.throws(() => planCustomerReturn({ ...input(), receivedDate: "" }), /received, resolved/);
  const beforeDelivery = input();
  beforeDelivery.originals[0].shipmentDate = "2026-12-07";
  assert.throws(() => planCustomerReturn(beforeDelivery), /original shipped item/);
  const pending = input("For Disposal");
  pending.destinations[0].disposed = false;
  assert.throws(() => planCustomerReturn(pending), /linked disposition/);
});

test("a vendor return only qualifies once its linked Return PO is Fully Received", () => {
  const incomplete = input("Request Back to Vendor");
  incomplete.destinations[0].returnPoStatus = "Confirmed";
  assert.throws(() => planCustomerReturn(incomplete), /must be Fully Received/);
});
