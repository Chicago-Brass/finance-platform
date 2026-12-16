import assert from "node:assert/strict";
import test from "node:test";
import { planAirtableInventory } from "./airtable-plan.mjs";

test("a billed PO retains its unassigned line when another line has excess demand", () => {
  const id = n => "rec" + String(n).padStart(14, "0");
  const row = (n, fields) => ({ id: id(n), fields });
  const result = planAirtableInventory({
    scope: { start: "2026-01-01", through: "2026-12-31" },
    ap: [], transactions: [], invoiceLines: [], finVendors: [], opsVendors: [], inWindowReceipts: [],
    finPos: [row(1, { fldSjPb6jFHcEFx0E: id(2), fldMH4h278hsKVkLB: [id(5)] })],
    opsPos: [row(2, { fldHPzffArRiUOPQq: "Standard PO", fldwQapzS10261spQ: [id(3), id(4)], fldEYG4BJwotG1Ph7: 5 })],
    opsLines: [
      row(3, { fld7nm9bfocUuT8td: [id(2)], fldRazqEU2g0dMr07: "Standard Item", fldMSFjEYFAPyvdFm: 1,
        fldEMUpFMD4XupgTv: 12, fldzO8j3mmHX4Nu8l: [id(6)] }),
      row(4, { fld7nm9bfocUuT8td: [id(2)], fldRazqEU2g0dMr07: "ERROR", fldMSFjEYFAPyvdFm: 2, fldEMUpFMD4XupgTv: 4 }),
    ],
    bills: [row(5, { fldGR6gQtFWyhcXXl: "2026-03-01", fldXwodwAuXLJt5rP: "AP - Product",
      fld9e6yDIv0PtBDV0: "AP", fldfXz4ZPzcTJfoy6: 25, fldcIaoLYHgegP17m: [id(1)] })],
    scheduleMtas: [row(6, { fldHZ8qlXNldUYKLl: 2, fld3wDEBWG7ajWbxv: [id(7)] })],
  });
  assert.deepEqual(result.rejectedPlans, []);
  assert.equal(result.result.byRule["STK-04B"].cents, 800);
  assert.equal(result.result.byRule["STK-04A"].cents, 1700);
  assert.equal(result.prepared[0].group.bills[0].freight, 500);
});
