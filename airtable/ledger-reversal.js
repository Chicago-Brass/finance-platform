// FIN Reverse Ledger / Cancel Entry - stamp Reverse Date once and request source-owned reversals.
// Runtime: native Airtable automation. Secret: Dual Ledger Webhook Secret. See DOCS below.

// ==================== CORE ====================

async function main() {
    const fields = SOURCE_FIELDS[sourceTableId];
    if (!fields) throw new Error("Use a configured FIN ledger source table ID.");
    if (!sourceRecordId) throw new Error("Map sourceRecordId to the trigger's FIN Airtable record ID.");
    if (!ledgerReversalUrl) throw new Error("Map ledgerReversalUrl to the dedicated ledger-reversal endpoint.");
    const table = base.getTable(sourceTableId);
    const record = await table.selectRecordAsync(sourceRecordId, { fields: [fields.reverse, fields.reverseDate, fields.reference] });
    if (!record) throw new Error(`Source record not found: ${sourceRecordId}`);
    if (!record.getCellValue(fields.reverse)) {
        console.log("Reverse Ledger / Cancel Entry is unchecked. No action.");
        return;
    }
    let journalEntryIds;
    const raw = record.getCellValueAsString(fields.reference);
    if (raw) {
        const references = JSON.parse(raw);
        if (references.version !== 1 || !Array.isArray(references.entries)) throw new Error("Invalid Ledger References.");
        journalEntryIds = references.entries
            .filter(entry => entry.environment === "main" && entry.kind === "journal")
            .map(entry => entry.id);
    }
    let reversalDate = record.getCellValue(fields.reverseDate);
    if (!reversalDate) {
        reversalDate = chicagoToday();
        // Persist before the request so a failed run or retry keeps the same accounting date.
        await table.updateRecordAsync(record.id, { [fields.reverseDate]: reversalDate });
    }
    const response = await fetch(ledgerReversalUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-ledger-secret": input.secret("Dual Ledger Webhook Secret") },
        body: JSON.stringify({ source: { tableId: sourceTableId, recordId: record.id }, reversalDate, ...(journalEntryIds ? { journalEntryIds } : {}) }),
    });
    if (!response.ok) throw new Error(`Ledger reversal failed (${response.status}): ${await response.text()}`);
    const result = await response.json();
    if (result.status === "pending_review" || result.status === "rejected") {
        console.log(`Ledger reversal: ${result.status}\nReview request: ${result.requestId}\n${result.status === "pending_review" ? "The reversal awaits approval." : "The reversal was rejected."}`);
        return;
    }
    if (result.source?.tableId !== sourceTableId || result.source?.recordId !== record.id || !Array.isArray(result.journalEntryIds) || !Array.isArray(result.reversalJournalEntryIds) || !Array.isArray(result.results)) {
        throw new Error("Unexpected reversal response. Journal ID fields were not changed.");
    }
    printResult(record.id, reversalDate, result);
}

// ==================== UTILS ====================

/** @type {Record<string, {reverse: string, reverseDate: string}>} */
const SOURCE_FIELDS = {
    tblzYDob4qF6Kha8u: { // FIN Loan Records
        reverse: "fldU7bIHpLpKokP5w", reverseDate: "fldqDuvGZjq0gP1Ik", reference: "fldXgKbJShp36SOzq",
    },
    tblCoBk0WB46B662R: { // FIN Direct Journal Entries - reuse Cancel Entry
        reverse: "flddPrINXnyy3oyBH", reverseDate: "fld1TFuRQFzFCpl1q", reference: "fldQXRenNBZa0dS2m",
    },
    tblrnXm1HN9y6HPxY: { // FIN Shipping Record
        reverse: "fld4Yt3NM58rdq8h7", reverseDate: "fldGuMWL4ZaEikHBW", reference: "fldjKkpuYD0wdISuL",
    },
    tblR61NG9i0giid28: { // FIN Payments
        reverse: "fldNtEQiswXd8mODj", reverseDate: "fldXItbQ15eokPT0P", reference: "fldpPZv5Pj6cjqC2Z",
    },
    tbldQXuqNEp8G5pfs: { // FIN Invoices
        reverse: "fldOZh1NZmJi9tqkb", reverseDate: "fld1SzFreZ84owLgq", reference: "fld1j9TIbgYCLbBSX",
    },
    tblV26TC0f6CKDneL: { // FIN Invoice Lines
        reverse: "fldEN2QtqnbyNjjDW", reverseDate: "fld5t7Tr5qraHGWP8", reference: "fldk9ztOCDg1VIZx8",
    },
    tbl1LgiUYt7Gc492d: { // FIN Prepay Expenses Log
        reverse: "fldnTDkZ6w2HdA3g0", reverseDate: "fldqX6PQbMnOCbTWC", reference: "fld95GSC4nPFhu1vp",
    },
    tblC0dbO5UMXzHma9: { // FIN Depreciation Table
        reverse: "fld421jsytudCyW6u", reverseDate: "fldroh8valB06yEvQ", reference: "fldpEeJxfQncYjD6j",
    },
};

function chicagoToday() {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(new Date()).map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
}

const { sourceTableId, sourceRecordId, ledgerReversalUrl } = input.config();
await main();

// ==================== HELPER ====================

function printResult(recordId, date, result) {
    const lines = ["--------------------------------------------------------", "LEDGER REVERSAL", "--------------------------------------------------------",
        `Record ID: ${recordId}`, `Reverse Date: ${date}`, `Journals reversed: ${result.reversedCount}`, `Already reversed: ${result.duplicateCount}`];
    if (!result.journalEntryIds.length) lines.push("No posted journals found for this record.");
    for (const entry of result.results) lines.push("", `Original journal: ${entry.journalEntryId}`, `Reversal journal: ${entry.reversalJournalEntryId}`, `Result: ${entry.status}`);
    console.log(lines.join("\n"));
}

/*
DOCS
PURPOSE / RUNTIME
  Native FIN automation. One record read; no category, allocation or amount calculations.
  One instance per owning table. Trigger: Reverse Ledger is checked, or Cancel Entry for Direct Journal Entries.
INPUTS / SECRET
  sourceTableId: a configured FIN Payments, Invoices, Invoice Lines, Prepay Expenses Log
    Depreciation Table, Shipping Records, Direct Journal Entries or Loan Records ID from SOURCE_FIELDS.
  sourceRecordId: trigger's Airtable record ID.
  SOURCE_FIELDS maps the reversal checkbox, Reverse Date and Ledger References. Only main journal IDs are sent.
  ledgerReversalUrl: https://inzobaubbikyiekcfarj.supabase.co/functions/v1/ledger-reversal
  Secret: Dual Ledger Webhook Secret, matching Edge LEDGER_WEBHOOK_SECRET.
WRITES / RETRIES
  Stamp an empty Reverse Date with today's America/Chicago date before the webhook.
  Keep an existing manual date unchanged, including after failure or retry.
  Supabase finds all journals by source table/record ID and owns the journal metadata writeback.
  No automatic retry. Rerun the same request after failure; the receiver deduplicates.
  Never clear dates, IDs or checkboxes. Unchecking does nothing. Repost only through the explicit ledger-daily operation.
  No linked payments/invoices are reversed merely because they reference this record.
LOCAL CHECK
  node airtable/check-ledger-reversal.cjs
*/
