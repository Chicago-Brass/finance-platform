const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "log-payment-events.js"), "utf8");
const { TABLE, P, I } = new Function(source.slice(0, source.indexOf("async function loadPaymentData")) + "return { TABLE: TABLES, P: PAYMENT_FIELDS, I: { type: \"fld9e6yDIv0PtBDV0\", vendorAR: \"fldbMLaxgnu81a0O0\" } };")();
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const execute = new AsyncFunction("base", "input", "console", source.replace("await main(paymentRecordId, eventType);", "return await main(paymentRecordId, eventType);"));

async function run(eventType, fields, invoices = []) {
    const logs = [], reads = [];
    const nativeFields = { ...fields };
    for (const field of [P.type, P.vendorType]) if (typeof nativeFields[field] === "string") nativeFields[field] = { name: nativeFields[field] };
    const payment = {
        id: "payment",
        getCellValue: field => nativeFields[field] ?? null,
        getCellValueAsString: field => nativeFields[field] == null ? "" : typeof nativeFields[field] === "object" && !Array.isArray(nativeFields[field]) ? nativeFields[field].name : String(nativeFields[field]),
    };
    const base = {
        getTable(id) {
            assert.equal(id, TABLE.payments, "Event routing reads only Payments");
            return {
                getField: f => ({ name: f }),
                async selectRecordAsync(idToRead) {
                    assert.equal(id, TABLE.payments);
                    return idToRead === "payment" ? payment : null;
                },
                async selectRecordsAsync(options) {
                    reads.push(options);
                    throw new Error("Event routing must not query linked records");
                },
            };
        },
    };
    const matches = await execute(base, { config: () => ({ paymentRecordId: "payment", eventType }) }, { log: message => logs.push(message) });
    assert.ok(Array.isArray(matches));
    const result = { matches };
    assert.equal(logs.length, 1);
    assert.ok(logs[0].includes(`\nMatched categories: ${result.matches.length}`));
    assert.ok(logs[0].includes(`\nEvent: Payment ${eventType === "cancelled" ? "Cancelled" : eventType === "returned" ? "Returned" : "Reconciled"}\n`));
    assert.ok(!logs[0].includes("; "));
    return { ...result, reads };
}
const rows = r => r.matches.map(m => m.tChartRow);

async function main() {
    assert.doesNotMatch(source, /\bfetch\s*\(|\b(?:create|update|delete)Records?Async\s*\(|\brequire\s*\(|\bimport\s/);
    assert.deepEqual(rows(await run("cancelled", { [P.cancelled]: true, [P.type]: "AP" })), [13]);
    assert.deepEqual(rows(await run("returned", { [P.returned]: true, [P.type]: "AP" })), [13]);
    assert.deepEqual(rows(await run("returned", { [P.returned]: true, [P.type]: "AR" })), []);
    assert.deepEqual(rows(await run("cancelled", { [P.cancelled]: false, [P.type]: "AP" })), []);
    assert.deepEqual(rows(await run("cancelled", { [P.cancelled]: true, [P.type]: "AR", [P.vendorType]: "AR - Product", [P.sent]: false })), []);
    const invoices = [
        { id: "product", fields: { [I.type]: "AR", [I.vendorAR]: "AR - Product" } },
        { id: "credit", fields: { [I.type]: "AR", [I.vendorAR]: "AR - Refund/Credit" } },
    ];
    const cancelled = await run("cancelled", { [P.cancelled]: true, [P.type]: "AR", [P.vendorType]: "AR - Product", [P.sent]: true }, invoices);
    assert.deepEqual(rows(cancelled), [7]);
    assert.equal(cancelled.reads.length, 0, "AR classification uses only the payment fields");
    assert.match(cancelled.matches[0].note, /unresolved/);
    assert.deepEqual(rows(await run("cancelled", { [P.cancelled]: true, [P.type]: "AR", [P.vendorType]: "AR - Product", [P.sent]: true }, invoices.slice(1))), [7]);
    for (const amount of [-0.01, 0.01, -10, 10, 0, null]) {
        const r = await run("reconciled", { [P.reconciled]: true, [P.discrepancy]: amount });
        assert.deepEqual(rows(r), amount ? [27] : []);
        assert.equal(r.reads.length, 0);
    }
    assert.deepEqual(rows(await run("cancelled", { [P.cancelled]: true, [P.type]: "AR", [P.vendorType]: "AR - Refund/Credit", [P.sent]: true }, invoices)), []);
    await assert.rejects(run("returned", { [P.returned]: true, [P.type]: "AP", [P.vendorType]: "AP - Product", [P.vendorTypesAP]: ["AP - Product", "AP - Credit"] }), /multiple Vendor Types/);
    assert.deepEqual(rows(await run("returned", { [P.returned]: true, [P.type]: "AP", [P.vendorType]: "AP - Product", [P.vendorTypesAP]: ["AP - Product", "AP - Product"] })), [13]);
    assert.deepEqual(rows(await run("returned", { [P.returned]: true, [P.type]: "AP", [P.vendorTypesAP]: ["AP - Product"], [P.vendorTypesAR]: [null] })), [13]);
    // Other checked events cannot leak into this event's categories.
    const all = { [P.cancelled]: true, [P.returned]: true, [P.reconciled]: true, [P.discrepancy]: 2, [P.type]: "AP" };
    for (const event of ["cancelled", "returned", "reconciled"]) assert.deepEqual(rows(await run(event, all)), event === "reconciled" ? [27] : [13]);
    assert.deepEqual(rows(await run("reconciled", { [P.reconciled]: false, [P.discrepancy]: 1 })), []);
    await assert.rejects(run("sent", {}), /Set eventType/);
    console.log("Passed: AP cancellation/return, Sent-only AR Product cancellation, event isolation, reconciliation signs/zero, scoped reads and readable logs.");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
