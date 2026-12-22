import assert from "node:assert/strict";
import test from "node:test";
import { historicalOverageRequest, loadCountAdjustments, planStockCount } from "./count-adjustments.ts";

const id = n => "rec" + String(n).padStart(14, "0");
const line = { id: id(1), item: id(2), adjustedOn: "2026-12-13", lineSource: "Inventory Adjustment", quantity: 2, unitCost: 8.91 };
const posting = plan => {
  const [category] = plan.event.categories;
  const [p] = category.postings;
  return [category.ruleCode, p.debitAccount.number, p.creditAccount.number, p.amount];
};

test("shortages and overages post opposite sides at the count difference cost", () => {
  const shortage = planStockCount({ ...line, context: "Shortage", quantity: -2 });
  const overage = planStockCount({ ...line, context: "Overage" });
  assert.deepEqual(posting(shortage), ["STK-12A", "009.102", "131.300", "17.82"]);
  assert.deepEqual(posting(overage), ["STK-12B", "131.300", "009.102", "17.82"]);
  assert.equal(shortage.event.categories[0].postings[0].branch, "Overhead");
  assert.equal(overage.event.categories[0].postings[0].branch, "Overhead");
  assert.equal(shortage.event.entryDate, line.adjustedOn);
  assert.equal(shortage.identity.quantityTenths, 20);
});

test("a reciprocal adjustment PO can own a dedicated line at a fractional quantity", () => {
  const plan = planStockCount({ ...line, context: "Overage", lineSource: undefined, quantity: 1.5, unitCost: 26.33,
    purchaseOrder: { id: id(3), type: "Standard PO", status: "Inventory Adjustment", inventoryAdjustment: true, linksBack: true } });
  assert.deepEqual(posting(plan), ["STK-12B", "131.300", "009.102", "39.50"]);
  assert.equal(plan.identity.po, id(3));
});

test("an ordinary PO, cancelled or return PO, and assigned or disposed items cannot post a count", () => {
  const bad = [
    { lineSource: "Purchasing" },
    { purchaseOrder: { id: id(3), type: "Standard PO", status: "Confirmed", linksBack: true } },
    { purchaseOrder: { id: id(3), type: "Return PO", status: "Inventory Adjustment", inventoryAdjustment: true, linksBack: true } },
    { purchaseOrder: { id: id(3), type: "Standard PO", status: "Cancelled", inventoryAdjustment: true, linksBack: true } },
    { purchaseOrder: { id: id(3), type: "Standard PO", status: "Inventory Adjustment", inventoryAdjustment: true, linksBack: true, returnOrder: true } },
    { purchaseOrder: { id: id(3), type: "Standard PO", status: "Inventory Adjustment", inventoryAdjustment: true, linksBack: false } },
    { assigned: true }, { disposed: true }, { returned: true },
  ];
  for (const fields of bad)
    assert.throws(() => planStockCount({ ...line, context: "Shortage", ...fields }), /dedicated unassigned/);
});

test("unknown direction, blank adjustment date, zero count, negative overage and missing cost require review", () => {
  for (const fields of [{ context: "" }, { adjustedOn: "" }, { quantity: 0 }, { quantity: -1 }, { unitCost: NaN }])
    assert.throws(() => planStockCount({ ...line, context: "Overage", ...fields }));
});

test("the Airtable intake selects only adjustment contexts, preserves blank dates for review, and excludes legacy rows", async () => {
  const fields = {
    fldpESgdr8JuTzKPH: "Test", fldayJNnIJ5RD6txl: "Shortage", fldny3SKxnByse1Gr: line.adjustedOn,
    fldgZAYnEEhJzv43v: line.lineSource, fldMSFjEYFAPyvdFm: line.quantity, fldEMUpFMD4XupgTv: 87.34, fldNAYy2DlwsLPxKg: 93.03,
    fldO4j2lDldc7G7GJ: [id(2)],
  };
  const fake = {
    async sourceField(_base, _table, field) {
      return field === "fldny3SKxnByse1Gr" ? "{Inventory Adjusted}" : "{Adjustment Context}";
    },
    async querySourceRecords(_base, _table, formula, selected) {
      assert.match(formula, /\{Adjustment Context\}="Shortage"/);
      assert.match(formula, /\{Adjustment Context\}="Overage"/);
      assert.match(formula, /NOT\(\{Inventory Adjusted\}\)/);
      assert.ok(selected.includes("fldO4j2lDldc7G7GJ"));
      assert.ok(selected.includes("fldNAYy2DlwsLPxKg"));
      assert.ok(!selected.includes("fldEMUpFMD4XupgTv"));
      return { records: [
        { id: id(1), fields },
        { id: id(2), fields: { ...fields, fldny3SKxnByse1Gr: undefined } },
        { id: id(3), fields: { ...fields, fldXO0mOsft92BcAA: true } },
        { id: id(4), fields: { ...fields, fldFqpyWo0yFpaaLV: [id(5)] } },
        { id: id(6), fields: { ...fields, fldNAYy2DlwsLPxKg: undefined } },
        { id: id(7), fields: { ...fields, fldNAYy2DlwsLPxKg: 0 } },
      ] };
    },
    async readSourceRecords() { return []; },
  };
  const result = await loadCountAdjustments(fake, "2026-12-01", "2026-12-13");
  assert.equal(result.ready.length, 1);
  assert.deepEqual(posting(result.ready[0].plan), ["STK-12A", "009.102", "131.300", "186.06"]);
  assert.equal(result.held.length, 5);
  assert.match(result.held[0].reason, /Inventory Adjusted date/);
  assert.match(result.held[1].reason, /Reverse Ledger is checked/);
  assert.match(result.held[2].reason, /dedicated unassigned/);
  for (const row of result.held.slice(3)) assert.match(row.reason, /Original Cost/);
});

test("placeholder items cannot acquire stock value from a catalog price", () => {
  for (const context of ["Shortage", "Overage"]) {
    assert.throws(() => planStockCount({ ...line, name: " all.strike.plate ", context }), /Placeholder/);
  }
});

test("an adjustment PO cannot promote an explicitly Purchasing line", () => {
  assert.throws(() => planStockCount({ ...line, context: "Overage", lineSource: "Purchasing",
    purchaseOrder: { id: id(3), type: "Standard PO", status: "Inventory Adjustment", inventoryAdjustment: true, linksBack: true } }),
    /dedicated unassigned/);
});

test("a direct return link blocks count intake even without a return MTA", async () => {
  for (const field of ["fldPJMLjqkSmGcg87", "fld4DsMNGzBHBkgy2"]) {
    const fake = {
      async sourceField() { return "{field}"; },
      async querySourceRecords() { return { records: [{ id: id(1), fields: { fldxdgdkCBXCrOJOk: [id(2)] } }] }; },
      async readSourceRecords(_base, table, ids, fields) {
        if (!ids.length) return [];
        assert.equal(table, "tblRSC6kMedF14TWn");
        assert.ok(fields.includes(field));
        return [{ id: id(2), fields: { [field]: "Return Transaction" } }];
      },
    };
    const result = await loadCountAdjustments(fake, "2026-01-01", "2026-12-31");
    assert.equal(result.ready.length, 0);
    assert.match(result.held[0].reason, /return transaction/);
  }
});

test("historical overages require a service request for one day, source and positive exact cents", () => {
  const request = { historicalOverage: true, expectedCents: 1782, recordId: line.id, from: line.adjustedOn, to: line.adjustedOn };
  assert.equal(historicalOverageRequest(false, {}), undefined);
  assert.throws(() => historicalOverageRequest(false, request), /service/);
  for (const change of [{ historicalOverage: "yes" }, { expectedCents: 0 }, { expectedCents: 1.1 }, { recordId: "" },
    { from: "2026-12-12" }, { from: "2027-01-01", to: "2027-01-01" }])
    assert.throws(() => historicalOverageRequest(true, { ...request, ...change }), /service/);
  assert.deepEqual(historicalOverageRequest(true, request), { id: line.id, date: line.adjustedOn, expectedCents: 1782 });
});

test("only assigned overages on reciprocal adjustment POs can enter historical review", () => {
  const order = { id: id(3), type: "Standard PO", status: "Inventory Adjustment", inventoryAdjustment: true, linksBack: true };
  const source = { ...line, context: "Overage", assigned: true, purchaseOrder: order };
  const historical = { id: line.id, date: line.adjustedOn, expectedCents: 1782 };
  assert.throws(() => planStockCount(source), /unassigned/);
  assert.deepEqual(posting(planStockCount(source, historical)), ["STK-12B", "131.300", "009.102", "17.82"]);
  for (const change of [{ id: id(4) }, { adjustedOn: "2026-12-14" }, { assigned: undefined }, { context: "Shortage" },
    { purchaseOrder: undefined }, { purchaseOrder: { ...order, linksBack: false } }, { lineSource: undefined },
    { returned: true }, { disposed: true }, { unitCost: 8.92 }])
    assert.throws(() => planStockCount({ ...source, ...change }, historical));
});
