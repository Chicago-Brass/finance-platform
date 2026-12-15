// OPS PO lines - send receipt and customer allocation changes for verified inventory posting.
const { sourceRecordId, ledgerInventoryUrl } = input.config();
const PO_LINE = "tblWJa1fBZ5N3Gr2R";
const REVERSE = "fldXO0mOsft92BcAA";

async function main() {
  if (!/^rec[A-Za-z0-9]{14}$/.test(sourceRecordId ?? "")) throw new Error("Map the triggering OPS PO line ID.");
  if (!ledgerInventoryUrl) throw new Error("Map the ledger-inventory endpoint.");
  const line = await base.getTable(PO_LINE).selectRecordAsync(sourceRecordId, { fields: [REVERSE] });
  if (!line || line.getCellValue(REVERSE)) return;
  const response = await fetch(ledgerInventoryUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ledger-secret": input.secret("Dual Ledger Webhook Secret") },
    body: JSON.stringify({ mode: "sync-ops-line", recordId: line.id }),
  });
  if (!response.ok) throw new Error(`Inventory PO line posting failed (${response.status}): ${await response.text()}`);
  const result = await response.json();
  console.log(`Inventory PO line ${result.status}`);
}

await main();

/*
DOCS
  Use the OPS KURT - PO Line(s) "When record updated" trigger. Watch Received Date,
  Schedule Main - Tag/Item Assigned (s), and Schedules - Main - Tag/Item Assigned.
  Map sourceRecordId and ledgerInventoryUrl and use the existing Dual Ledger Webhook Secret.
  The worker validates the payable and posted stock cost, and owns Ledger References.
  Clearing the last customer link is a stock return, so dispatch updates with empty links too.
  Exclude Ledger References, Reverse Ledger and Reverse Date from the trigger fields.
*/
