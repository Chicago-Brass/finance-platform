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

test("payments retain the payment reference and use staff and both application legs", async () => {
  const field = (id, linkedTableId) => ({ id, type: linkedTableId ? "multipleRecordLinks" : "singleLineText", options: { linkedTableId } });
  const table = (id, ...fields) => ({ id, primaryFieldId: "name", fields: [field("name"), ...fields] });
  const schema = { tables: [table(TABLES.invoices, field(short), field(INVOICE_FIELDS.clients, "clients"),
    field(INVOICE_FIELDS.vendors, "vendors"), field(INVOICE_FIELDS.staff, "staff")), table("clients"), table("vendors"), table("staff"), table(TABLES.payments)] };
  const client = new AirtableClient("test-only", Date.now() + 70_000, async url => {
    if (url.includes("/meta/")) return Response.json(schema);
    const records = url.includes("/staff?") ? [{ id:"s", fields:{name:"Staff One"} }]
      : url.includes("/vendors?") ? [{ id:"v", fields:{name:"Vendor One"} }]
      : ["staff","credit","bill"].map(id => ({id, fields:{[short]:"INV."+id, [INVOICE_FIELDS.staff]:["s"],
        [INVOICE_FIELDS.vendors]:id === "staff" ? [] : ["v"]}}));
    return Response.json({ records });
  });
  await client.initialize();
  const event = { source: {tableId: TABLES.payments, recordId:"p"}, referenceNumber:"ACH-42", categories:[
    { postings:[{amount:"1",invoiceRecordId:"staff"}] },
    { postings:[{amount:"5",debitInvoiceRecordId:"credit",creditInvoiceRecordIds:["bill"]},{amount:"0",invoiceRecordId:"staff"}] }
  ]};
  await addJournalDisplay(client,event);
  assert.equal(event.referenceNumber,"ACH-42");
  assert.deepEqual(event.categories[0].display.vendorNames,["Staff One"]);
  assert.deepEqual(event.categories[1].display.vendorNames,["Vendor One"]);
  assert.deepEqual(event.categories[1].display.invoiceLabels,{credit:"INV.credit",bill:"INV.bill"});
});
