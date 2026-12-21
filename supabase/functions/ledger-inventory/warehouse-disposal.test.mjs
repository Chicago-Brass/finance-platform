import assert from "node:assert/strict";
import test from "node:test";
import { loadWarehouseDisposal, planWarehouseDisposal } from "./warehouse-disposal.ts";

const id = "rec00000000000001";
const mirrorId = "rec00000000000002";

function client({ amount = 407.70, item = "HINGE", returned = "No", count = 1 } = {}) {
  return {
    readSourceRecords: async () => [{ id, fields: {
      fldpESgdr8JuTzKPH: item, fldMSFjEYFAPyvdFm: 6, fldPabsQCU720JJA8: true,
      fldpPlEQAO5pAQ2xY: "2026-09-17", fldSvEPicygzboQKb: returned,
    } }],
    sourceField: async (_base, _table, field) => field,
    querySourceRecords: async (_base, _table, formula, fields) => {
      assert.match(formula, /HINGE.*=6.*2026-09-17/);
      assert.ok(fields.includes("fldHmNBEZDm1lD2cF"));
      return { records: Array.from({ length: count }, () => ({ id: mirrorId, fields: { fldHmNBEZDm1lD2cF: amount } })) };
    },
  };
}

test("use FIN Original Cost Extended once for the whole disposal", async () => {
  const source = await loadWarehouseDisposal(client(), id);
  const event = planWarehouseDisposal(source, "Chicago");
  assert.equal(event.entryDate, "2026-09-17");
  assert.equal(event.categories[0].ruleCode, "STK-11");
  assert.deepEqual(event.categories[0].postings[0], {
    debitAccount: { number: "009.102" }, creditAccount: { number: "131.300" },
    amount: "407.70", branch: "Chicago", poRecordId: undefined, sourceRecordIds: [id, mirrorId],
  });
});

test("skip zero, placeholders and customer returns", async () => {
  assert.equal(await loadWarehouseDisposal(client({ amount: 0 }), id), undefined);
  assert.equal(await loadWarehouseDisposal(client({ item: "ALL.STRIKE.PLATE" }), id), undefined);
  assert.equal(await loadWarehouseDisposal(client({ returned: "Yes" }), id), undefined);
});

test("wait for a unique FIN counterpart and a usable extended cost", async () => {
  await assert.rejects(loadWarehouseDisposal(client({ count: 0 }), id), /unique/);
  await assert.rejects(loadWarehouseDisposal(client({ count: 2 }), id), /unique/);
  await assert.rejects(loadWarehouseDisposal(client({ amount: null }), id), /Original Cost Extended/);
});

test("direct return transactions cannot become warehouse disposals", async () => {
  const api = client();
  const [row] = await api.readSourceRecords();
  row.fields.fldxdgdkCBXCrOJOk = [mirrorId];
  api.readSourceRecords = async (_base, table) => table === "tblRSC6kMedF14TWn"
    ? [{ id: mirrorId, fields: { fld4DsMNGzBHBkgy2: "Return Transaction" } }] : [row];
  assert.equal(await loadWarehouseDisposal(api, id), undefined);
});
