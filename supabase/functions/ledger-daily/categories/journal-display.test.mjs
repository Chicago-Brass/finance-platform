import assert from "node:assert/strict";
import { test } from "node:test";
import { AirtableClient } from "../airtable.ts";
import { expenseWorkerFields } from "../definitions.ts";
import { addJournalDisplay } from "./journal-display.ts";

const { TABLES, INVOICE_FIELDS } = expenseWorkerFields;
const short = "fld0fjHao1e7VIu76";

test("display labels follow the journal's posted links and tolerate unavailable Airtable data", async () => {
  const field = (id, tableId) => ({ id, type: "singleLineText", ...(tableId && { options: { linkedTableId: tableId } }) });
  const table = (id, ...fields) => ({ id, primaryFieldId: "name", fields: [field("name"), ...fields] });
  const schema = { tables: [table(TABLES.invoices, field(short), field(INVOICE_FIELDS.clients, "clients"),
    field(INVOICE_FIELDS.vendors, "vendors")), table("clients"), table("vendors"), table(TABLES.payments)] };
  const client = new AirtableClient("test-only", Date.now() + 70_000, async url => {
    if (url.includes("/meta/")) return Response.json(schema);
    if (url.includes("/vendors?")) return new Response("", { status: 403 });
    return Response.json({ records: url.includes("/clients?") ? [
      { id: "c1", fields: { name: "Client One" } }, { id: "c2", fields: {} },
    ] : [{ id: "i1", fields: { [short]: "INV.1234" } }] });
  });
  await client.initialize();
  const event = { source: { tableId: TABLES.lines, recordId: "line" }, categories: [
    { postings: [{ amount: "5.00", invoiceRecordId: "i1", clientRecordIds: ["c1", "c1"], vendorRecordId: "v1" },
      { amount: "0.00", invoiceRecordId: "i2", clientRecordId: "c2" }] },
    { postings: [{ amount: "15.00", invoiceRecordIds: ["i2"], clientRecordIds: ["c2", "c3"] }] },
  ] };
  await addJournalDisplay(client, event);
  assert.deepEqual(event.categories[0].display, { clientNames: ["Client One"], vendorNames: [], referenceNumber: "INV.1234" });
  assert.deepEqual(event.categories[1].display, { clientNames: [], vendorNames: [], referenceNumber: undefined });
  event.source.tableId = TABLES.payments;
  await addJournalDisplay(client, event);
  assert.equal(event.categories[0].display.referenceNumber, undefined);
});

test("missing display data uses one invoice's direct links or transaction-client lookup and the payment's own check reference", async () => {
  const lookup = "fldhSlQE8zvp6g3KQ";
  const check = "fld5kjaad4LQMjkKG";
  const field = (id, linkedTableId) => ({ id, options: { linkedTableId } });
  const invoices = new Map([
    ["invoice1", { [INVOICE_FIELDS.vendors]: [{ id: "vendor" }], [lookup]: ["Customer", "Customer"], [short]: "INV.42" }],
    ["invoice2", { [lookup]: ["Customer", "Another customer"] }],
  ]);
  const client = {
    table: table => ({ fields: table === TABLES.payments ? [field(check)]
      : [field(INVOICE_FIELDS.clients, "clients"), field(INVOICE_FIELDS.vendors, "vendors"), field(lookup), field(short)] }),
    readRecords: async (table, ids) => [...new Set(ids)].map(id => ({
      id, name: table === "vendors" ? "Vendor" : id,
      value: field => invoices.get(id)?.[field],
      text: field => field === check ? "CHECK-42" : invoices.get(id)?.[field] ?? "",
    })),
  };
  const event = { source: { tableId: TABLES.payments, recordId: "payment" }, referenceNumber: "", categories: [
    { postings: [{ amount: "1.00", invoiceRecordId: "invoice1" }] },
    { postings: [{ amount: "1.00", invoiceRecordId: "invoice2" }] },
    { postings: [{ amount: "1.00", invoiceRecordIds: ["invoice1", "invoice2"] }] },
  ] };
  await addJournalDisplay(client, event);
  assert.deepEqual(event.categories.map(category => category.display), [
    { clientNames: ["Customer"], vendorNames: ["Vendor"], referenceNumber: "CHECK-42" },
    { clientNames: [], vendorNames: [], referenceNumber: "CHECK-42" },
    { clientNames: [], vendorNames: [], referenceNumber: "CHECK-42" },
  ]);
  assert.equal(event.referenceNumber, "", "Keep the posting identity unchanged");
});
