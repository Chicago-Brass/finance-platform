import test from "node:test";
import assert from "node:assert/strict";
import { calculateCommitments } from "./commitments.ts";

const po = fields => ({ id: "po", fields: {
  fldHPzffArRiUOPQq: "Standard PO", fld2Hl3xfBE8uEvgj: "Confirmed", fldnOBGoogIDSpfOZ: "2026-12-12",
  fldVLpL547vSa9kLA: ["order"], fldwQapzS10261spQ: ["line", "stock"], ...fields,
}});
const line = (id, fields) => ({ id, fields: {
  fld7nm9bfocUuT8td: ["po"], fldRazqEU2g0dMr07: "Standard Item", fldMSFjEYFAPyvdFm: 2.5,
  fldEMUpFMD4XupgTv: 20, fldob6YNdYhSm7uUu: 0.01, ...fields,
}});

test("a confirmed customer PO uses raw cost and quantity and excludes stock", () => {
  assert.deepEqual(calculateCommitments([po()], [line("line"), line("stock", { fldm3rV2NYqMkTa4P: true })]), {
    candidates: [{ id: "po", date: "2026-12-12", cents: 5001, quantity: 25 }], held: [],
  });
});

test("a missing or unrelated line is held and never booked as a partial commitment", () => {
  assert.deepEqual(calculateCommitments([po()], [line("line")]), { candidates: [], held: ["po"] });
  assert.deepEqual(calculateCommitments([po()], [line("line"), line("stock", { fld7nm9bfocUuT8td: ["other"] })]),
    { candidates: [], held: ["po"] });
});

test("non-customer, cancelled and return POs do not create commitments", () => {
  for (const fields of [{ fldVLpL547vSa9kLA: [] }, { fld2Hl3xfBE8uEvgj: "Cancelled" }, { fldHPzffArRiUOPQq: "Return PO" }]) {
    assert.deepEqual(calculateCommitments([po(fields)], [line("line")]), { candidates: [], held: [] });
  }
});
