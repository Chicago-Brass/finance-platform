// FIN ledger checkbox action. Map sourceRecordId from the matching Airtable record.
async function main() {
    const { action, sourceTableId, sourceRecordId, requestFieldId, ledgerDailyUrl, resumeRunKey } = input.config();
    if (!["post", "queueRepost"].includes(action)) throw new Error("Set action to post or queueRepost.");
    if (!/^tbl[A-Za-z0-9]{14}$/.test(sourceTableId) || !/^rec[A-Za-z0-9]{14}$/.test(sourceRecordId)) {
        throw new Error("Provide the table ID and map the triggering record ID.");
    }

    if (!/^fld[A-Za-z0-9]{14}$/.test(requestFieldId)) throw new Error("Provide the request checkbox field ID.");
    const table = base.getTable(sourceTableId);
    const record = await table.selectRecordAsync(sourceRecordId, { fields: [requestFieldId] });
    if (!record) throw new Error("The ledger source record no longer exists.");
    if (!record.getCellValue(requestFieldId)) return;

    const source = { tableId: sourceTableId, recordId: sourceRecordId };
    let body = action === "queueRepost" ? { enqueueRepost: true, source } : {
        source, dryRun: false, maxRecords: 50,
        fromDate: "1900-01-01", toDate: "9999-12-31",
        runKey: resumeRunKey || `airtable-post:${sourceRecordId}:${Date.now()}`,
    };
    const webhookSecret = input.secret("Dual Ledger Webhook Secret");
    if (!ledgerDailyUrl || !webhookSecret) throw new Error("Configure the existing ledger URL and secret.");
    const deadline = Date.now() + 50_000;
    while (body) {
        if (body.runKey) output.set("runKey", body.runKey);
        const response = await fetch(ledgerDailyUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-ledger-secret": webhookSecret },
            body: JSON.stringify(body),
        });
        const result = await response.json();
        if (!response.ok || result.busy) throw new Error(result.error || "The ledger is busy. Use the same run key to resume this request.");
        if (action === "queueRepost") {
            output.set("repostOn", result.repostOn);
            output.set("requests", result.requests);
            await table.updateRecordAsync(sourceRecordId, { [requestFieldId]: false });
            return;
        }
        output.set("posted", result.stats?.posted ?? 0);
        output.set("existing", result.stats?.existing ?? 0);
        output.set("errors", result.errors ?? []);
        if (result.done) {
            if (result.stats?.errors) throw new Error("Some rules failed. Review the error details in the automation output.");
            await table.updateRecordAsync(sourceRecordId, { [requestFieldId]: false });
            return;
        }
        body = result.requestForResume;
        if (!body || Date.now() + 30_000 >= deadline) throw new Error("Posting is unfinished. Resume this request with the same run key from the output.");
    }
}
await main();

/*
DOCUMENTATION
Trigger: When a record matches conditions. The action checkbox is checked.
Inputs: action (post or queueRepost), sourceTableId, sourceRecordId, requestFieldId, ledgerDailyUrl.
Optional input: resumeRunKey for repeating an unfinished manual post.
Secret: Dual Ledger Webhook Secret. Use the existing secret and POST it as x-ledger-secret.
Queue Repost: Invoices and Loan Records only. Reversal stays a separate action.
The backend owns all Ledger References and reversal writeback.
*/
