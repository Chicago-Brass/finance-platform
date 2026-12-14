const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "log-payment-categories.js"), "utf8");
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const runScript = new AsyncFunction("base", "input", "console", source.replace("await main(input.config().paymentRecordId);", "return await main(input.config().paymentRecordId);"));
const constants = new Function(source.slice(0, source.indexOf("async function readRecords")) + "return { TABLE: TABLES, P: PAYMENT_FIELDS, I: { ...INVOICE_FIELDS, type: \"fld9e6yDIv0PtBDV0\", vendorAR: \"fldbMLaxgnu81a0O0\", vendorAP: \"fldXwodwAuXLJt5rP\" }, L: INVOICE_LINE_FIELDS, A: ACCOUNT_FIELDS, T: TRANSACTION_FIELDS };")();
const { TABLE, P, I, L, A, T } = constants;

function record(id, fields) {
    return {
        id,
        getCellValue: field => fields[field] ?? null,
        getCellValueAsString: field => {
            const value = fields[field];
            return value == null ? "" : typeof value === "object" && !Array.isArray(value) ? value.name : String(value);
        },
    };
}

function fixture(paymentFields = {}, invoiceFields = []) {
    const stores = Object.fromEntries(Object.values(TABLE).map(id => [id, new Map()]));
    const add = (table, id, fields) => stores[table].set(id, record(id, fields));
    const link = id => ({ id, name: id });
    invoiceFields.forEach((fields, i) => add(TABLE.invoices, `invoice${i}`, fields));
    const label = value => value?.name || value;
    const sourceTypesAP = invoiceFields.map(fields => label(fields[I.vendorAP])).filter(Boolean);
    const sourceTypesAR = invoiceFields.map(fields => label(fields[I.vendorAR])).filter(Boolean);
    const vendorTypes = [...new Set([...sourceTypesAP, ...sourceTypesAR])];
    const invoiceTypes = [...new Set(invoiceFields.map(fields => label(fields[I.type])).filter(Boolean))];
    add(TABLE.payments, "payment", {
        [P.sent]: true,
        [P.type]: invoiceTypes.length === 1 ? invoiceTypes[0] : "",
        [P.vendorType]: vendorTypes.length === 1 ? vendorTypes[0] : "",
        [P.vendorTypesAP]: sourceTypesAP,
        [P.vendorTypesAR]: sourceTypesAR,
        [P.invoices]: invoiceFields.map((_, i) => link(`invoice${i}`)),
        ...paymentFields,
    });
    return { stores, add, link };
}

async function run(f) {
    const reads = [];
    const logs = [];
    const base = {
        getTable(id) {
            assert.ok(f.stores[id], `Unexpected table: ${id}`);
            return {
                getField: field => ({ name: field }),
                async selectRecordAsync(recordId, options) {
                    assert.ok(options.fields.length);
                    reads.push({ id, recordIds: [recordId], fields: options.fields });
                    return f.stores[id].get(recordId) || null;
                },
                async selectRecordsAsync(options) {
                    assert.ok(options.recordIds.length > 0 && options.recordIds.length <= 100);
                    assert.ok(options.fields.length);
                    reads.push({ id, ...options });
                    return { records: options.recordIds.map(recordId => f.stores[id].get(recordId)).filter(Boolean) };
                },
            };
        },
    };
    const matches = await runScript(base, { config: () => ({ paymentRecordId: "payment" }) }, { log: (...args) => logs.push(args) });
    assert.ok(Array.isArray(matches));
    const result = { matches };
    assert.equal(new Set(matches.map(match => match.category)).size, matches.length);
    assert.equal(logs.filter(args => args[0].includes(`\nMatched categories: ${result.matches.length}`)).length, 1);
    assert.ok(!logs.some(args => args.some(value => typeof value === "string" && value.startsWith('{"'))));
    const report = logs[logs.length - 1][0];
    assert.ok(report.includes("PAYMENT SUMMARY\n--------------------------------------------------------\nPayment ID:"));
    assert.ok(!report.includes("; Method") && !report.includes("; Vendor Type"));
    for (const match of result.matches) {
        assert.ok(report.includes(`Category: ${match.category}\nT-Chart row: ${match.tChartRow}`));
    }
    return { ...result, reads };
}

const select = name => ({ name });
const ar = vendor => ({ [I.type]: select("AR"), [I.vendorAR]: select(vendor) });
const ap = vendor => ({ [I.type]: select("AP"), [I.vendorAP]: select(vendor) });
const rows = result => result.matches.map(match => match.tChartRow);

async function main() {
    assert.doesNotMatch(source, /\bfetch\s*\(|\b(?:create|update|delete)Records?Async\s*\(|\brequire\s*\(|\bimport\s/);
    let result = await run(fixture({ [P.sent]: false }, [ap("AP - Product")]));
    assert.deepEqual(rows(result), []);
    assert.equal(result.reads.length, 1);

    // Payments linked to more than one distinct Vendor Type are rejected before routing.
    let f = fixture({ [P.recordType]: select("Regular Payment"), [P.method]: select("Our ACH / Wire") }, [
        { ...ap("AP - Product"), [I.purchaseOrders]: [{ id: "po" }] }, ap("AP - Credit"),
    ]);
    await assert.rejects(run(f), /multiple Vendor Types: AP - Product, AP - Credit/);
    f = fixture({ [P.vendorType]: "AP - Product" }, [ap("AP - Product"), ap("AP - Credit")]);
    await assert.rejects(run(f), /multiple Vendor Types/);
    f = fixture({ [P.vendorTypesAP]: [null], [P.vendorTypesAR]: [null] });
    assert.deepEqual(rows(await run(f)), []);
    // A payment classification is authoritative even when old invoice labels differ.
    f = fixture({ [P.type]: "AP", [P.vendorType]: "AP - Product", [P.recordType]: select("Regular Payment"), [P.method]: select("Our ACH / Wire") }, [
        { ...ar("AR - Refund/Credit"), [I.purchaseOrders]: [{ id: "po" }] },
    ]);
    result = await run(f);
    assert.deepEqual(rows(result), [8]);
    assert.ok(result.reads.filter(read => read.id === TABLE.invoices).every(read => ![I.type, I.vendorAR, I.vendorAP].some(field => read.fields.includes(field))));
    f = fixture({ [P.type]: "AP", [P.vendorType]: "AP - Credit", [P.accounts]: [{ id: "bank" }] }, [ap("AP - Product")]);
    f.add(TABLE.accounts, "bank", { [A.number]: "112.100" });
    assert.deepEqual(rows(await run(f)), [14]);
    f = fixture({}, [ap("AP - Product"), ar("AR - Non-Product")]);
    await assert.rejects(run(f), /multiple Vendor Types/);

    f = fixture({ [P.recordType]: select("CC Batch Payment"), [P.miniPayments]: [{ id: "mini" }], [P.accounts]: [{ id: "bank" }] });
    f.add(TABLE.accounts, "bank", { [A.number]: "0747" });
    result = await run(f);
    assert.deepEqual(rows(result), [10]);
    assert.ok(!("invoices" in result.matches[0]));
    assert.ok(!result.reads.some(r => r.id === TABLE.invoices));

    f = fixture({ [P.accounts]: [{ id: "sourceBank" }] }, [{ ...ap("AP - Expenses (Non-Sales Tax)"), [I.accounts]: [{ id: "destinationBank" }] }]);
    f.add(TABLE.accounts, "sourceBank", { [A.number]: "112.100" });
    f.add(TABLE.accounts, "destinationBank", { [A.number]: "0747" });
    assert.deepEqual(rows(await run(f)), [20]);

    for (const [amount, expected] of [[0, []], [0.99, [5]], [1, []], [1.01, []]]) {
        result = await run(fixture({ [P.overpaid]: amount }, [ar("AR - Product")]));
        assert.deepEqual(rows(result), expected);
    }
    for (const [amount, expected] of [[1, []], [1.01, [4]]]) {
        result = await run(fixture({ [P.overpaid]: amount }, [{ ...ar("AR - Refund/Credit"), [I.application]: select("Credit to Another Order") }]));
        assert.deepEqual(rows(result), expected);
    }
    result = await run(fixture({}, [{ ...ar("AR - Refund/Credit"), [I.application]: select("Cash Refund") }]));
    assert.deepEqual(rows(result), [6]);
    assert.deepEqual(rows(await run(fixture({ [P.overpaid]: 100 }))), []);

    // Deposit includes blank shipment dates, earlier payments and the shipment day itself.
    for (const [shipDate, paymentDate, expected] of [
        [null, "2026-10-12", 2], [[], "2026-10-12", 2], [[""], "2026-10-12", 2],
        [["10/13/2026"], "2026-10-12", 2], [["10/13/2026"], "2026-10-13", 2],
        [["10/13/2026"], "2026-10-14", 3], [["9/30/2026"], "2026-10-01", 3],
        [["1/1/2026"], "2025-12-31", 2], [["12/31/2025"], "2026-01-01", 3],
    ]) {
        f = fixture({ [P.date]: paymentDate }, [{ ...ar("AR - Product"), [I.firstShipDate]: shipDate, [I.transactions]: [{ id: "transaction" }] }]);
        f.add(TABLE.transactions, "transaction", { [T.clearToPurchase]: select("YES") });
        result = await run(f);
        assert.deepEqual(rows(result), [expected]);
        assert.equal(result.matches[0].paymentFilters[P.date], paymentDate);
        assert.deepEqual(result.matches[0].invoices[0].filters[I.firstShipDate], shipDate);
        f.add(TABLE.transactions, "transaction", { [T.clearToPurchase]: select("NO") });
        assert.deepEqual(rows(await run(f)), []);
    }
    // A shared payment can be a deposit for one invoice and after-shipment for another.
    f = fixture({ [P.date]: "2026-10-13" }, [
        { ...ar("AR - Product"), [I.firstShipDate]: ["10/14/2026"], [I.transactions]: [{ id: "transaction" }] },
        { ...ar("AR - Product"), [I.firstShipDate]: ["10/12/2026"], [I.transactions]: [{ id: "transaction" }] },
    ]);
    f.add(TABLE.transactions, "transaction", { [T.clearToPurchase]: select("YES") });
    result = await run(f);
    assert.deepEqual(rows(result), [2, 3]);
    assert.equal(result.reads.filter(read => read.id === TABLE.transactions).length, 1, "Shipment categories share their transaction read");
    assert.deepEqual(result.matches.map(m => m.invoices.map(i => i.invoiceRecordId)), [["invoice0"], ["invoice1"]]);
    f = fixture({ [P.date]: null }, [{ ...ar("AR - Product"), [I.firstShipDate]: ["10/13/2026"], [I.transactions]: [{ id: "transaction" }] }]);
    f.add(TABLE.transactions, "transaction", { [T.clearToPurchase]: select("YES") });
    await assert.rejects(run(f), /Payment Date is missing/);

    f = fixture({}, [{ ...ap("AP - Staff"), [I.accounts]: [{ id: "salary" }], [I.statusAP]: select("Fully Unpaid") }]);
    f.add(TABLE.accounts, "salary", { [A.number]: "005.101" });
    assert.deepEqual(rows(await run(f)), []);

    f = fixture({}, [{ ...ar("AR - Non-Product"), [I.lines]: [{ id: "line1" }, { id: "line2" }] }]);
    f.add(TABLE.lines, "line1", { [L.type]: select("Non-Discount") });
    f.add(TABLE.lines, "line2", { [L.type]: select("Discount"), [L.accounts]: [{ id: "rebate" }] });
    f.add(TABLE.accounts, "rebate", { [A.number]: "004.011" });
    assert.deepEqual(rows(await run(f)), []);
    f.add(TABLE.lines, "line1", { [L.type]: select("Non-Discount"), [L.accounts]: [{ id: "rebate" }] });
    result = await run(f);
    assert.deepEqual(rows(result), [28]);
    assert.equal(result.matches[0].invoices[0].lines.length, 1);

    for (const [vendor, code, expected] of [
        ["AP - Staff", "005.101", 16], ["AP - Expenses (Non-Sales Tax)", "232.100", 17],
        ["AR - Non-Product", "231.200", 18], ["AP - Expenses (Non-Sales Tax)", "231.200", 19],
        ["AP - Expenses (Non-Sales Tax)", "316.100", 21], ["AR - Non-Product", "311.200", 22],
        ["AP - Expenses (Non-Sales Tax)", "242.100", 23], ["AR - Non-Product", "122.100", 24],
        ["AP - Expenses (Non-Sales Tax)", "143.200", 25],
    ]) {
        f = fixture({}, [{ ...(vendor.startsWith("AR") ? ar(vendor) : ap(vendor)), [I.accounts]: [{ id: "account" }], [I.statusAP]: select("Fully Paid") }]);
        f.add(TABLE.accounts, "account", { [A.number]: code });
        assert.deepEqual(rows(await run(f)), [expected]);
    }

    f = fixture({ [P.recordType]: select("Regular Payment"), [P.method]: select("CC - Visa") }, Array.from({ length: 101 }, () => ({ ...ap("AP - Product"), [I.vendors]: [{ id: "vendor" }] })));
    result = await run(f);
    assert.deepEqual(rows(result), [9]);
    assert.equal(result.matches[0].invoices.length, 101);
    assert.equal(result.reads.filter(r => r.id === TABLE.invoices).length, 2);
    f.stores[TABLE.invoices].delete("invoice5");
    await assert.rejects(run(f), /Missing linked records.*invoice5/);
    assert.deepEqual(rows(await run(fixture())), []);
    console.log("Passed: payment classification, multiple-type rejection, same-type batches, shipment boundaries, account/line filters, shared shipment read and missing links.");
}

module.exports = { run, record, constants };
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
