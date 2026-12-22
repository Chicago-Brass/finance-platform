import assert from "node:assert/strict";
import test from "node:test";
import { scanPhase, cogsMilestones, deliveredDiscount, readDeliveredDiscounts, invoiceDates, coordinationMilestones, fields, freightMilestones, salesMilestones, transactionFields } from "./rules.mjs";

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

test("only display transactions are excluded from sales", () => {
  assert.equal(evaluate({ type: ["Replacement Transaction"] }).length, 2);
  for (const type of [[], ["Unknown Transaction"]]) assert.equal(evaluate({ type }).length, 2);
  for (const type of [["Display Transaction"], ["Standard Transaction", "Display Transaction"]]) {
    assert.deepEqual(evaluate({ type }), []);
  }
});

test("sales require a conversion date regardless of status", () => {
  assert.equal(evaluate({ status: "Order" }).length, 2);
  assert.deepEqual(evaluate({ status: "Quote" }).map(row => row.milestone), ["converted", "delivered"]);
  for (const converted of [null, undefined, ""]) assert.deepEqual(evaluate({ converted }), []);
  assert.deepEqual(evaluate({ converted: "2025-12-31" }).map(row => row.milestone), ["delivered"]);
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

test("missing conversion excludes only product revenue on a delivered item", () => {
  const record = { id: "item", fields: {
    [fields.delivered]: end, [fields.amount]: 100, [fields.cost]: 60, [fields.freight]: 8,
  } };
  assert.deepEqual(scanPhase("items", start, end).rows([record]).map(row => row.milestone),
    ["delivered-freight", "delivered-cogs"]);
});

test("delivered freight follows the item date, even when no product sale qualifies", () => {
  const record = { id: "rec00000000000001", fields: {
    [fields.delivered]: "2026-12-18", [fields.freight]: 10.125,
    [fields.type]: ["Standard Transaction"], [fields.branch]: ["Chicago"],
  } };
  assert.deepEqual(salesMilestones(record, start, end), []);
  assert.deepEqual(freightMilestones(record, start, end), [{
    record_id: record.id, milestone: "delivered-freight", event_date: "2026-12-18", amount: 10.125, branch: "Chicago",
  }]);
  record.fields[fields.type] = ["Display Transaction"];
  assert.deepEqual(freightMilestones(record, start, end), []);
});

test("coordination uses the complete delivery date and preserves signed fees", () => {
  const record = { id: "rec00000000000001", fields: {
    [transactionFields.delivered]: "2026-10-01", [transactionFields.amount]: -300,
    [transactionFields.type]: "Standard Transaction", [transactionFields.branch]: ["Chicago", "Milwaukee"],
  } };
  assert.deepEqual(coordinationMilestones(record, start, end), [{
    record_id: record.id, milestone: "delivered-coordination", event_date: "2026-10-01", amount: -300, branch: null,
  }]);
  assert.deepEqual(coordinationMilestones(record, "2026-10-02", end), []);
  record.fields[transactionFields.type] = "Return Transaction";
  assert.deepEqual(coordinationMilestones(record, start, end), []);
});

test("historical invoice dates use FIN invoice dates only", () => {
  const bill = {id:"A", fields:{"Invoice Date":"2025-12-17", "Paid Date":"2026-01-03"}};
  assert.deepEqual(invoiceDates([bill], ["A"]), [{invoice_id:"A", invoice_date:"2025-12-17"}]);
  assert.throws(() => invoiceDates([], ["A"]));
  assert.throws(() => invoiceDates([bill, bill], ["A"]));
  assert.throws(() => invoiceDates([{id:"A", fields:{"Paid Date":"2026-01-03"}}], ["A"]));
});

test("Delivered discounts include unpaid lines by invoice date and exclude only expired discounts", () => {
  const fields = { "Line Type": "Discount", "Invoice Date": ["2026-12-04"],
    "Linked Invoice": ["bill"], "Line Amount ": -33.29 };
  for (const status of ["Open", "Applied", undefined]) {
    const [line] = deliveredDiscount({ id: "line", fields: { ...fields, "Discount Line Status": status } });
    assert.deepEqual(line, { source_id: "line", invoice_date: "2026-12-04", amount: -33.29,
      invoice_id: "bill", branch: "Overhead", line_status: status ?? null });
  }
  for (const overrides of [{ "Invoice Date": ["2025-12-31"] }, { "Invoice Date": ["2027-01-01"] }, { "Discount Line Status": "Expired" }, { "Line Type": "Product" }]) {
    assert.deepEqual(deliveredDiscount({ fields: { ...fields, ...overrides } }), []);
  }
  assert.deepEqual(deliveredDiscount({ fields: { "Line Type": "Discount" } }), []);
  assert.throws(() => deliveredDiscount({ fields: { ...fields, "Linked Invoice": ["a","b"] } }));
  assert.throws(() => deliveredDiscount({ fields: { ...fields, "Line Amount ": null } }));
});

test("Never publish a partial discount scan when the next page fails", async t => {
  t.mock.method(globalThis, "fetch", async url => url.searchParams.has("offset")
    ? new Response(null, { status: 429 }) : Response.json({ records: [], offset: "next" }));
  await assert.rejects(readDeliveredDiscounts("test"), /429/);
});

test("2026 Delivered COGS includes unbilled MTAs and signed returns without requiring conversion", () => {
  const cost = (type, value, date = "2026-10-01") => cogsMilestones({ id: "item", fields: {
    [fields.type]: type, [fields.cost]: value, [fields.delivered]: date, [fields.branch]: ["Chicago"],
  } }, "2025-01-01", "2026-12-31");
  assert.deepEqual(cost(["Return Transaction"], -2.125), [{ record_id: "item", milestone: "delivered-cogs",
    amount: -2.125, event_date: "2026-10-01", branch: "Chicago" }]);
  assert.equal(cost([], 12)[0].amount, 12);
  assert.equal(cost([], 0)[0].amount, 0);
  assert.deepEqual(cost(["Standard Transaction", "Display Transaction"], 12), []);
  assert.deepEqual(cost([], 12, null), []);
  assert.deepEqual(cost([], 12, "2025-12-31"), []);
});

test("scan phases keep transaction fees separate from MTA price, freight and cost", () => {
  const items = scanPhase("items", start, end);
  const transactions = scanPhase("transactions", start, end);
  assert.throws(() => scanPhase("unexpected", start, end));
  assert.equal(items.url.pathname, "/v0/app0Q1UMEdUeWl538/tblDhJAJFVYBQ4plD");
  assert.equal(transactions.url.pathname, "/v0/app0Q1UMEdUeWl538/tblKAChQnBIblK2gS");
  assert.deepEqual(items.url.searchParams.getAll("fields[]"), Object.values(fields));
  assert.deepEqual(transactions.url.searchParams.getAll("fields[]"), Object.values(transactionFields));
  const record = { id: "rec00000000000001", fields: {
    [fields.type]: ["Standard Transaction"], [fields.status]: "Order",
    [fields.converted]: start, [fields.delivered]: end, [fields.amount]: 90,
    [fields.cost]: 42, [fields.freight]: 9,
    [transactionFields.delivered]: end, [transactionFields.amount]: 11,
  } };
  assert.deepEqual(items.rows([record]).map(r => [r.milestone, r.amount]), [
    ["converted", 90], ["delivered", 90], ["converted-freight", 9], ["delivered-freight", 9], ["converted-cogs", 42], ["delivered-cogs", 42],
  ]);
  assert.deepEqual(transactions.rows([record]).map(r => [r.milestone, r.amount]), [["delivered-coordination", 11]]);
});

test("converted signed costs include returns and ignore reason, status and delivery", () => {
  const f = { [fields.converted]: "2026-01-01", [fields.delivered]: "2025-12-31",
    [fields.cost]: -99.68, [fields.type]: ["Return Transaction"], [fields.freight]: 10 };
  assert.deepEqual(scanPhase("items", "2026-01-01", "2026-12-31").rows([{ id: "M", fields: f }]),
    [{ record_id: "M", milestone: "converted-cogs", amount: -99.68, event_date: "2026-01-01", branch: null }]);
});

test("converted fees need positive amounts and use their own inclusive calendar dates", () => {
  for (const [rule, source, key] of [[coordinationMilestones, transactionFields, transactionFields.amount],
      [freightMilestones, fields, fields.freight]]) {
    const f = { [source.converted]: "2026-12-31", [source.delivered]: "2027-01-01", [key]: 1 };
    const run = () => rule({ id: "r", fields: f }, "2026-01-01", "2026-12-31");
    assert.equal(run().length, 1);
    for (const amount of [0, -1]) { f[key] = amount; assert.deepEqual(run(), []); }
  }
});

import { shippedTax } from "./rules.mjs";
test("shipped item tax is independent of invoice, conversion and delivery", () => {
  const run = changes => shippedTax({id:"item",fields:{
    [fields.shipped]:start,[fields.status]:"Order",[fields.tax]:2.125,
    [fields.states]:["recBmKx69AVyxG2zq"],...changes}},start,end);
  assert.equal(run({})[0].tax,2.125);
  assert.equal(run({[fields.status]:"Delivered",[fields.tax]:-3})[0].tax,-3);
  for (const changes of [{[fields.status]:"Quote"},{[fields.status]:"Cancelled"},{[fields.tax]:0},{[fields.states]:["other"]},
    {[fields.shipped]:null},{[fields.shipped]:"2099-01-01"}]) assert.deepEqual(run(changes),[]);
  assert.throws(()=>run({[fields.states]:["recBmKx69AVyxG2zq","recVTQDzEPNrhDfze"]}));
  assert.match(scanPhase("items",start,end).url.searchParams.get("filterByFormula"),/Shipped Out Date/);
});
