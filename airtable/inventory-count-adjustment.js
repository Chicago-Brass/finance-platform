// OPS inventory count - send one PO line to the ledger worker for posting and metadata writeback.
const { sourceRecordId, ledgerInventoryUrl } = input.config();
const TABLE = "tblWJa1fBZ5N3Gr2R";
const CONTEXT = "fldayJNnIJ5RD6txl";
const DATE = "fldny3SKxnByse1Gr";
const REVERSE = "fldXO0mOsft92BcAA";

async function main() {
    if (!/^rec[A-Za-z0-9]{14}$/.test(sourceRecordId ?? "")) throw new Error("Map the triggering PO line ID.");
    if (!ledgerInventoryUrl) throw new Error("Map the ledger-inventory endpoint.");
    const line = await base.getTable(TABLE).selectRecordAsync(sourceRecordId, { fields: [CONTEXT, DATE, REVERSE] });
    if (!line) throw new Error("PO line not found.");
    const context = line.getCellValue(CONTEXT)?.name;
    const date = line.getCellValue(DATE);
    if (!["Shortage", "Overage"].includes(context) || !date || line.getCellValue(REVERSE)) return;
    const response = await fetch(ledgerInventoryUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-ledger-secret": input.secret("Dual Ledger Webhook Secret") },
        body: JSON.stringify({ mode: "stock-count-sync", recordId: line.id, from: date, to: date }),
    });
    if (!response.ok) throw new Error(`Inventory count posting failed (${response.status}): ${await response.text()}`);
    const result = await response.json();
    if (!Array.isArray(result.journalEntryIds) || result.journalEntryIds.length !== 1)
        throw new Error("Expected one confirmed journal for the PO line.");
    console.log(`Inventory count ${result.status}: ${result.journalEntryIds[0]}`);
}

await main();

/*
DOCS
  Native OPS automation. Trigger when a Shortage or Overage line has an adjustment date, an item,
  positive PO Line Cost, nonzero Quantity and Reverse Ledger unchecked. The worker also verifies
  the dedicated Inventory Adjustment line or PO. Pass sourceRecordId and ledgerInventoryUrl.
  Use a separate Reverse Ledger checkbox automation with ledger-reversal.js.
  The Supabase worker rereads the source, validates the quantity and cost, and owns Ledger References.
  Exclude Ledger References and Reverse Date from posting triggers to prevent writeback loops.
  A failed writeback can be retried against the same source without creating a second journal.
*/
