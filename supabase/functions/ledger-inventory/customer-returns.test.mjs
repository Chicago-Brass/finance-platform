import assert from "node:assert/strict";
import test from "node:test";
import { planCustomerReturn, RETURN_MTA_TABLE } from "./customer-returns.ts";

const rid = n => "rec" + String(n).padStart(14, "0");
const day = "2026-12-05";
const input = (outcome = "Add To Stock") => ({
  id: rid(1), transaction: rid(2), transactionType: "Return Transaction", item: rid(3),
  ...(outcome === "For Disposal" && { disposalDecisionDate: day }),
  receivedDate: day, resolved: true, outcome, quantity: 15,
  ...(outcome === "Request Back to Vendor" && { vendorDisposition: { quantity: 15, branch: "Chicago", vendorNames: ["Test Vendor"] } }),
  ...(outcome === "Add To Stock" && { stockDisposition: { unitCostCents: 101, branch: "Chicago", vendorNames: [] } }),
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
  assert.deepEqual(pairs(stock), [["131.300", "004.010", "1.52"]]);
  assert.deepEqual(pairs(vendor), [["131.400", "004.010", "1.51"]]);
});
test("customer disposal debits Returns Disposed Of against original COGS", () => {
  const dispose = planCustomerReturn(input("For Disposal")).event;
  assert.equal(dispose.entryDate, day);
  assert.throws(() => planCustomerReturn({ ...input("For Disposal"), disposalDecisionDate: undefined }), /Last Modified/);
  assert.equal(dispose.categories[0].ruleCode, "STK-10");
  assert.deepEqual(pairs(dispose), [["004.012", "004.010", "1.51"]]);
});
test("a parent Return PO does not override a confirmed restock or disposal", () => {
  for (const [outcome, expectedRule] of [["Add To Stock", "STK-08"], ["For Disposal", "STK-10"]]) {
    const item = input(outcome);
    item.destinations = [{ ...item.destinations[0], vendorReturn: true, returnPoStatus: "Inventory Adjustment" }];
    assert.equal(planCustomerReturn(item).event.categories[0].ruleCode, expectedRule);
  }
});
test("restoring the remainder recovers exactly the original cost and over-returns are rejected", () => {
  const result = planCustomerReturn(input("For Disposal"), new Map([[rid(4), 15]]));
  assert.deepEqual(pairs(result.event), [["004.012", "004.010", "1.50"]]);
  assert.throws(() => planCustomerReturn(input("For Disposal"), new Map([[rid(4), 16]])), /exceed/);
});
test("multiple complete original MTAs preserve each branch and cost, while ambiguous partial leaves no journal", () => {
  const record = input("For Disposal");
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
  const beforeDelivery = input("For Disposal");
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
  const missing = input("Request Back to Vendor");
  missing.destinations[0].vendorReturn = false;
  assert.throws(() => planCustomerReturn(missing), /must be Fully Received/);
});

test("single-return loading reads the owner by ID and keeps OPS reads on the OPS client", async () => {
  const { loadCustomerReturnSources } = await import("./customer-return-source.mjs");
  const { RETURN_MTA_BASE, RETURN_MTA_LEDGER } = await import("../_shared/schedule-mta.ts");
  const id = rid(80), original = rid(81), destination = rid(82), opsLine = rid(83);
  const calls = [];
  const schedule = {
    async readSourceRecords(base, table, ids, fields) {
      assert.equal(base, RETURN_MTA_BASE);
      calls.push({ table, ids });
      if (ids.includes(id)) {
        assert.equal(table, RETURN_MTA_TABLE);
        assert.ok(fields.includes(RETURN_MTA_LEDGER.reverse));
        return [{ id, fields: { fldmqQKV8BkRVqDcS: [original], fldRXVl0j8qUyuvMN: [destination] } }];
      }
      if (ids.includes(destination)) return [{ id: destination, fields: { fldl2VLRmAYt4BqHX: opsLine } }];
      return [];
    },
  };
  const ops = {
    async readSourceRecords(base, table, ids) {
      assert.equal(base, "appHRH3XsxSDnNc6u");
      calls.push({ table, ids });
      return [];
    },
  };
  const data = await loadCustomerReturnSources(schedule, id, ops);
  assert.equal(data.returns[0].id, id);
  assert.ok(calls.some(call => call.table === "tblWJa1fBZ5N3Gr2R" && call.ids.includes(opsLine)));
});

test("a return with its reversal checkbox checked stays out of posting", async () => {
  const { prepareCustomerReturns } = await import("./customer-return-source.mjs");
  const { RETURN_MTA_LEDGER } = await import("../_shared/schedule-mta.ts");
  const row = { id: rid(90), fields: {
    fld9Azgp37tOlRAGK: "Add To Stock", fldVGXv4qNnPqXclc: [day], [RETURN_MTA_LEDGER.reverse]: true,
  } };
  const sources = { returns: [row], originals: [], transactions: [], mirrors: [], lines: [], orders: [], vendors: [] };
  assert.deepEqual(prepareCustomerReturns(sources, day, day), { ready: [], held: [] });
  delete row.fields[RETURN_MTA_LEDGER.reverse];
  assert.equal(prepareCustomerReturns(sources, day, day).held[0].id, row.id);
});


test("vendor routing uses matching current quantities and original unit cost across item and shipment discrepancies", () => {
  const item = input("Request Back to Vendor");
  item.quantity = 40;
  item.vendorDisposition = { quantity: 40, branch: "Minneapolis", vendorNames: ["Return PO Vendor"], po: rid(7) };
  item.originals[0].item = rid(8);
  item.originals[0].shipmentDate = "2026-12-07";
  const result = planCustomerReturn(item, new Map([[rid(4), 30]]));
  assert.deepEqual(pairs(result.event), [["131.400", "004.010", "4.01"]]);
  assert.equal(result.event.categories[0].postings[0].branch, "Minneapolis");
  assert.equal(result.event.categories[0].postings[0].poRecordId, rid(7));
  assert.deepEqual(result.event.categories[0].display.vendorNames, ["Return PO Vendor"]);
  item.vendorDisposition.quantity = 30;
  assert.throws(() => planCustomerReturn(item), /quantity must match/);
});

test("restock uses the current item, quantity, and cost with or without a conflicting original", () => {
  const record = input();
  record.quantity = 45;
  record.originals[0].item = rid(8);
  record.originals[0].shipmentDate = "";
  const result = planCustomerReturn(record, new Map([[rid(4), 30]]));
  assert.deepEqual(pairs(result.event), [["131.300", "004.010", "4.55"]]);
  assert.deepEqual(result.allocations, []);
  assert.deepEqual(result.event.categories[0].postings[0].sourceRecordIds, [rid(1), rid(2), rid(3), rid(5)]);
  record.originals = [];
  assert.deepEqual(planCustomerReturn(record), result);
  record.stockDisposition.unitCostCents = 0;
  assert.throws(() => planCustomerReturn(record), /unit cost on the return MTA/);
});

test("a complete vendor return ignores an unreceived placeholder without a PO", async () => {
  const { prepareCustomerReturns } = await import("./customer-return-source.mjs");
  const outcome = "Request Back to Vendor";
  const row = (id, fields) => ({ id: rid(id), fields });
  const source = {
    returns: [row(1, {
      fld3wDEBWG7ajWbxv: [rid(2)], fld9Azgp37tOlRAGK: outcome, fldaGWW00TpeFLgRu: true,
      fldxMrPazbw0tt2jQ: [true], fldVGXv4qNnPqXclc: [day], fldHZ8qlXNldUYKLl: -2,
      fldmqQKV8BkRVqDcS: [rid(4)], fldlYs4e6iXippxXG: [rid(3)], fldRXVl0j8qUyuvMN: [rid(5), rid(6)],
    })],
    transactions: [row(2, { fldaXDqn6jU5sHSdO: [rid(1)], fldZz3X8otDZ5yShV: "Return Transaction" })],
    originals: [row(4, { fldH3SEODWucOHrmM: [rid(1)], fldHZ8qlXNldUYKLl: 2,
      fldx28wU5LKDuLskf: 10, fldlYs4e6iXippxXG: [rid(3)] })],
    mirrors: [row(5, { fldiGhXnLJGTJ0pDC: [rid(1)], fldl2VLRmAYt4BqHX: rid(7) }),
      row(6, { fldiGhXnLJGTJ0pDC: [rid(1)], fldl2VLRmAYt4BqHX: rid(8) })],
    lines: [row(7, { fld7nm9bfocUuT8td: [rid(9)], fldLO5tEkjGPM9MT9: outcome, fldMSFjEYFAPyvdFm: -2 }),
      row(8, { fldLO5tEkjGPM9MT9: outcome, fldMSFjEYFAPyvdFm: -2 })],
    orders: [row(9, { fldHPzffArRiUOPQq: "Return PO", fld2Hl3xfBE8uEvgj: "Fully Received" })],
    vendors: [],
  };
  const prepared = prepareCustomerReturns(source, day, day);
  assert.equal(prepared.held.length, 0);
  assert.deepEqual(prepared.ready[0].input.destinations.map(line => line.line), [rid(7)]);
  assert.deepEqual(pairs(prepared.ready[0].plan.event), [["131.400", "004.010", "20.00"]]);
  source.returns[0].fields.fldx28wU5LKDuLskf = 4;
  assert.equal(prepareCustomerReturns(source, day, day).ready[0].componentConflict, undefined);
  source.originals[0].fields.fldlYs4e6iXippxXG = [rid(12)];
  assert.equal(prepareCustomerReturns(source, day, day).ready[0].componentConflict, true);
  source.returns[0].fields.fldx28wU5LKDuLskf = 10;
  assert.equal(prepareCustomerReturns(source, day, day).ready[0].componentConflict, undefined);
  source.lines[0].fields.fldMSFjEYFAPyvdFm = -1;
  assert.equal(prepareCustomerReturns(source, day, day).ready.length, 0);
});

test("an unlinked vendor return uses current cost only for matching fully received Return PO units", () => {
  const row = input("Request Back to Vendor");
  row.originals = [];
  Object.assign(row.vendorDisposition, { po: rid(7), unitCostCents: 1200 });
  const plan = planCustomerReturn(row);
  assert.deepEqual(plan.allocations, []);
  assert.equal(plan.event.categories[0].postings[0].amount, "18.00");
  assert.equal(plan.event.categories[0].postings[0].debitAccount.number, "131.400");
  row.vendorDisposition.quantity = 10;
  assert.throws(() => planCustomerReturn(row), /quantity/);
  row.vendorDisposition.quantity = 15;
  row.vendorDisposition.unitCostCents = 0;
  assert.throws(() => planCustomerReturn(row), /cost/);
});

test("stock uses the Schedule vendor when there is no vendor PO", async () => {
  const { stockVendors } = await import("./customer-return-source.mjs");
  assert.deepEqual(stockVendors(["PO vendor"], ["Catalog"]), ["PO vendor"]);
  assert.deepEqual(stockVendors([], [" Catalog ", "Catalog", null]), ["Catalog"]);
  assert.deepEqual(stockVendors([], undefined), []);
});

test("a disposal without an original vendor can display the current official vendor without changing cost", () => {
  const record = input("For Disposal");
  record.disposalVendors = ["Official"];
  assert.deepEqual(planCustomerReturn(record).event.categories[0].display.vendorNames, ["Test Vendor"]);
  record.originals[0].vendorNames = [];
  const event = planCustomerReturn(record).event;
  assert.deepEqual(event.categories[0].display.vendorNames, ["Official"]);
  assert.deepEqual(pairs(event), [["004.012", "004.010", "1.51"]]);
});

test("disposal uses the FIN extended total while preserving original quantity and branches", () => {
  const value = input("For Disposal");
  value.originals = [
    { ...value.originals[0], quantity: 10, branch: "Chicago" },
    { ...value.originals[0], id: rid(8), quantity: 5, branch: "Milwaukee" },
  ];
  value.disposalCost = { amountCents: 1001, finIds: [rid(9)] };
  const { event, allocations } = planCustomerReturn(value);
  assert.deepEqual(pairs(event), [["004.012", "004.010", "6.67"], ["004.012", "004.010", "3.34"]]);
  assert.deepEqual(allocations.map(row => row.quantity), [10, 5]);
  assert.deepEqual(event.categories[0].postings.map(row => row.branch), ["Chicago", "Milwaukee"]);
  assert.ok(event.categories[0].postings.every(row => row.sourceRecordIds.includes(rid(9))));
});

test("STK-10 uses the resolved return MTA and verifies the linked disposal independently", async () => {
  const { prepareCustomerReturns } = await import("./customer-return-source.mjs");
  const row = (id, fields) => ({ id: rid(id), fields });
  const source = {
    returns: [row(1, {
      fld3wDEBWG7ajWbxv: [rid(2)], fld9Azgp37tOlRAGK: "For Disposal", fldaGWW00TpeFLgRu: true,
      fldGOESdXzjrFmPxQ: "Return Item", fldeMVt4lK0lCwzWG: day, fldxMrPazbw0tt2jQ: [true], fldVGXv4qNnPqXclc: [day],
      fldHZ8qlXNldUYKLl: -2, fldmqQKV8BkRVqDcS: [rid(4)], fldlYs4e6iXippxXG: [rid(3)], fldRXVl0j8qUyuvMN: [rid(5)],
    })],
    transactions: [row(2, { fldaXDqn6jU5sHSdO: [rid(1)], fldZz3X8otDZ5yShV: "Return Transaction" })],
    originals: [row(4, { fldH3SEODWucOHrmM: [rid(1)], fldHZ8qlXNldUYKLl: 2,
      fldcnKoxVAiqvTF0r: day, fldx28wU5LKDuLskf: 10, fldlYs4e6iXippxXG: [rid(3)] })],
    mirrors: [row(5, { fldiGhXnLJGTJ0pDC: [rid(1)], fldl2VLRmAYt4BqHX: rid(7) })],
    lines: [row(7, { fldPabsQCU720JJA8: true, fldpPlEQAO5pAQ2xY: day, fldMSFjEYFAPyvdFm: 2 })],
    orders: [], vendors: [],
  };
  const ready = () => prepareCustomerReturns(source, day, day).ready;
  assert.deepEqual(pairs(ready()[0].plan.event), [["004.012", "004.010", "20.00"]]);
  source.lines[0].fields.fldLO5tEkjGPM9MT9 = "Add To Stock";
  assert.equal(ready().length, 1);
  source.returns[0].fields.fldGOESdXzjrFmPxQ = "Standard Item";
  assert.equal(ready().length, 0);
  source.returns[0].fields.fldGOESdXzjrFmPxQ = "Return Item";
  source.lines[0].fields.fldPabsQCU720JJA8 = false;
  assert.equal(ready().length, 0);
});
