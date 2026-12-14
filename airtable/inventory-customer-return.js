// Schedule customer return - send the owning MTA ID for ledger posting and reference writeback.
const { sourceRecordId, ledgerInventoryUrl } = input.config();
const TABLE = "tblwb6hTGQddUcwv3";
const RESOLVED = "fldaGWW00TpeFLgRu";
const OUTCOME = "fld9Azgp37tOlRAGK";
const REVERSE = "fldBlOLpG4Sy2SItn";
const outcomes = ["Add To Stock", "Request Back to Vendor", "For Disposal"];

async function main() {
    if (!/^rec[A-Za-z0-9]{14}$/.test(sourceRecordId ?? "")) throw new Error("Map the triggering Schedule return MTA ID.");
    if (!ledgerInventoryUrl) throw new Error("Map the ledger-inventory endpoint.");
    const item = await base.getTable(TABLE).selectRecordAsync(sourceRecordId, { fields: [RESOLVED, OUTCOME, REVERSE] });
    if (!item) throw new Error("Schedule return MTA not found.");
    const outcome = item.getCellValue(OUTCOME)?.name;
    if (!item.getCellValue(RESOLVED) || item.getCellValue(REVERSE) || !outcomes.includes(outcome)) return;
    const response = await fetch(ledgerInventoryUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-ledger-secret": input.secret("Dual Ledger Webhook Secret") },
        body: JSON.stringify({ mode: "customer-return-sync", recordId: item.id }),
    });
    if (!response.ok) throw new Error(`Customer return posting failed (${response.status}): ${await response.text()}`);
    const result = await response.json();
    if (["waiting", "skipped"].includes(result.status)) {
        console.log(`Customer return ${result.status}: ${result.reason}`);
        return;
    }
    if (!Array.isArray(result.journalEntryIds) || result.journalEntryIds.length !== 1 ||
        !result.ledgerPostings?.some(link => link.id === result.journalEntryIds[0])) {
        throw new Error("Expected one confirmed journal and its Schedule MTA ledger link.");
    }
    console.log(`Customer return ${result.status}: ${result.journalEntryIds[0]}`);
}

await main();

/*
DOCS
  Native Schedule automation. Run for a physically received return MTA when Return Fully Resolved
  and When Received Back have been set. Map sourceRecordId and the production ledgerInventoryUrl.
  The worker verifies the original and OPS outcome, and retries the same MTA when OPS evidence is late.
  Keep Ledger References, Reverse Ledger and Reverse Date out of posting triggers.
  Use a separate Reverse Ledger checkbox automation with ledger-reversal.js.
*/
