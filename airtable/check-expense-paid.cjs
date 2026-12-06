// Native Airtable mocks only. No live webhook or Airtable write methods are available.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "expense-paid.js"), "utf8");
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const select = name => ({ name });
const link = id => ({ id, name: id });

async function harness(config = {}, response = {}) {
    const stores = new Map(), calls = [], reads = [], logs = [];
    const base = { getTable(table) { return {
        async selectRecordAsync(id, { fields }) {
            reads.push({ table, ids: [id], fields });
            return record(table, id, fields);
        },
        async selectRecordsAsync({ recordIds, fields }) {
            assert.ok(recordIds.length && recordIds.length <= 100);
            reads.push({ table, ids: recordIds, fields });
            return { records: recordIds.map(id => record(table, id, fields)).filter(Boolean) };
        },
    }; } };
    function record(table, id, fields) {
        const stored = stores.get(table)?.get(id);
        if (!stored) return null;
        const getCellValue = field => {
            assert.ok(fields.includes(field), `Unselected field ${field}`);
            return stored.fields[field] ?? null;
        };
        return {
            id, name: fields.includes("fldMZyzqDidRujeZS") ? stored.name : "Unnamed record",
            getCellValue,
            getCellValueAsString(field) {
                const value = getCellValue(field);
                return value == null ? "" : typeof value === "object" ? value.name : String(value);
            },
        };
    }
    const input = {
        config() { return { invoiceRecordId: "invoice", ledgerWebhookUrl: "https://example.test/ledger-payment", ...config }; },
        secret(name) { assert.equal(name, "Dual Ledger Webhook Secret"); return "test-secret"; },
    };
    const fetch = async (url, options) => {
        assert.equal(new URL(url).hostname, "example.test");
        assert.equal(options.headers["x-ledger-secret"], "test-secret");
        const body = JSON.parse(options.body);
        assert.equal("paymentRecordId" in body, false);
        assert.equal(body.eventType, "paid");
        for (const category of body.categories) {
            assert.equal("notes" in category, false);
            for (const posting of category.postings) assert.equal("notes" in posting, false);
        }
        calls.push(body);
        return { ok: response.ok !== false, status: 400, text: async () => "test failure", json: async () => ({ results: body.categories.map(c => ({ ruleCode: c.ruleCode, status: c.postings.length ? "posted" : "noop" })) }) };
    };
    const console = { log: text => logs.push(text) };
    const api = await new AsyncFunction("base", "input", "console", "fetch", source.replace("await main(invoiceRecordId);", "return { TABLES, INVOICE_FIELDS, PAYMENT_FIELDS, ACCOUNT_FIELDS, main };"))(base, input, console, fetch);
    const { TABLES: T, INVOICE_FIELDS: I, PAYMENT_FIELDS: P, ACCOUNT_FIELDS: A } = api;
    const add = (table, id, fields, name = id) => {
        if (!stores.has(table)) stores.set(table, new Map());
        stores.get(table).set(id, { fields, name });
    };
    const invoice = (type = "AP", vendor = "AP - Product", fields = {}) => add(T.invoices, "invoice", {
        [I.type]: select(type), [I.vendorTypeAP]: select(vendor), [I.vendorTypeAR]: select(vendor),
        [I.amount]: 125.555, [I.date]: "2026-10-31", ...fields,
    }, "INV - Native primary name");
    return { ...api, T, I, P, A, calls, reads, logs, stores, add, invoice,
        native: () => new AsyncFunction("base", "input", "console", "fetch", source)(base, input, console, fetch) };
}

(async () => {
    let count = 0;
    const check = async (name, run) => { try { await run(); count++; } catch (error) { error.message = `${name}: ${error.message}`; throw error; } };
    const cardInvoice = (h, fields = {}, method = "CC - Amex") => {
        h.invoice("AP", "AP - Expenses (Non-Sales Tax)", {
            [h.I.paymentStatus]: select("Fully Paid"), [h.I.payments]: [link("cardPayment")],
            [h.I.accounts]: [link("software")], ...fields,
        });
        h.add(h.T.payments, "cardPayment", { [h.P.method]: select(method) });
        h.add(h.T.accounts, "software", { [h.A.number]: "008.001" });
    };
    await check("Both card methods post the full invoice once with a paid invoice identity", async () => {
        for (const method of ["CC - Amex", "CC - Visa"]) {
            const h = await harness(); cardInvoice(h, {}, method); await h.native();
            assert.equal(h.calls.length, 1); assert.equal(h.reads.length, 3);
            const b = h.calls[0], c = b.categories[0], p = c.postings[0];
            assert.equal(b.categories.length, 1); assert.equal(c.ruleCode, "EXP-02");
            assert.equal(b.eventType, "paid"); assert.equal(b.entryDate, "2026-10-31");
            assert.equal(b.invoiceRecordId, "invoice"); assert.equal(b.source.recordId, "invoice");
            assert.equal(b.source.recordName, "INV - Native primary name");
            assert.deepEqual(p.debitAccount, { recordId: "software", number: "008.001" });
            assert.equal(p.creditAccount.number, "231.100"); assert.equal(p.amount, "125.56");
            assert.deepEqual(p.paymentRecordIds, ["cardPayment"]);
        }
    });
    await check("Invoice status and AP exclusions filter before linked reads", async () => {
        for (const [type, vendor, status] of [["AR", "AR - Non-Product", "Fully Paid"], ["AP", "AP - Product", "Fully Paid"], ["AP", "AP - Credit", "Fully Paid"], ["AP", "AP - Assets", "Partially Paid"], ["AP", "AP - Staff", "Fully Unpaid"]]) {
            const h = await harness();
            h.invoice(type, vendor, { [h.I.paymentStatus]: select(status), [h.I.payments]: [link("missing")], [h.I.amount]: null });
            assert.deepEqual(await h.main("invoice"), []); assert.equal(h.calls.length, 0); assert.equal(h.reads.length, 1);
        }
    });
    await check("No payment or a noncard method does not read the debit account", async () => {
        for (const method of ["Our ACH / Wire", "Paid via Credits", ""]) {
            const h = await harness(); cardInvoice(h, { [h.I.accounts]: [link("missing")] }, method);
            assert.deepEqual(await h.main("invoice"), []); assert.equal(h.calls.length, 0); assert.equal(h.reads.length, 2);
        }
        const h = await harness(); cardInvoice(h, { [h.I.payments]: [] });
        assert.deepEqual(await h.main("invoice"), []); assert.equal(h.reads.length, 1);
    });
    await check("Multiple linked card payments do not multiply Invoice Amount", async () => {
        const h = await harness(); cardInvoice(h, { [h.I.payments]: [link("cardPayment"), link("second")] });
        h.add(h.T.payments, "second", { [h.P.method]: select("CC - Visa") });
        await h.main("invoice"); assert.equal(h.calls[0].categories[0].postings.length, 1);
        assert.equal(h.calls[0].categories[0].postings[0].amount, "125.56");
    });
    await check("Missing and multiple debit accounts fail rather than guessing a split", async () => {
        for (const accounts of [[], [link("software"), link("other")]]) {
            const h = await harness(); cardInvoice(h, { [h.I.accounts]: accounts, [h.I.amount]: 0 });
            await assert.rejects(h.main("invoice"), /exactly one debit account/); assert.equal(h.calls.length, 0);
        }
    });
    await check("Missing linked records and account numbers fail before POST", async () => {
        for (const [table, id] of [["payments", "cardPayment"], ["accounts", "software"]]) {
            const h = await harness(); cardInvoice(h); h.stores.get(h.T[table]).delete(id);
            await assert.rejects(h.main("invoice"), /Missing linked records/); assert.equal(h.calls.length, 0);
        }
        const h = await harness(); cardInvoice(h); h.add(h.T.accounts, "software", {});
        await assert.rejects(h.main("invoice"), /no Account Number/); assert.equal(h.calls.length, 0);
    });
    await check("Zero is a no-op and invalid monetary amounts never post", async () => {
        const h = await harness(); cardInvoice(h, { [h.I.amount]: 0 }); await h.main("invoice");
        assert.deepEqual(h.calls[0].categories[0].postings, []);
        for (const amount of [null, NaN, Infinity, -1, Number.MAX_SAFE_INTEGER]) {
            const h = await harness(); cardInvoice(h, { [h.I.amount]: amount });
            await assert.rejects(h.main("invoice")); assert.equal(h.calls.length, 0);
        }
    });
    await check("Identity, date, URL and HTTP failures stay explicit", async () => {
        let h = await harness(); await assert.rejects(h.main(""), /Map invoiceRecordId/); await assert.rejects(h.main("missing"), /Invoice not found/);
        h = await harness(); cardInvoice(h, { [h.I.date]: null }); await assert.rejects(h.main("invoice"), /Invoice Date/); assert.equal(h.calls.length, 0);
        h = await harness({ ledgerWebhookUrl: "" }); cardInvoice(h); await assert.rejects(h.main("invoice"), /ledgerWebhookUrl/);
        h = await harness({}, { ok: false }); cardInvoice(h); await assert.rejects(h.main("invoice"), /Ledger webhook failed/);
    });
    await check("Refs and invoice date are retained without generated notes", async () => {
        const h = await harness(); cardInvoice(h, { [h.I.date]: "2026-11-04T02:00:00Z", [h.I.vendors]: [link("vendor")] });
        await h.main("invoice"); assert.equal(h.calls[0].entryDate, "2026-11-03");
        assert.equal(h.calls[0].categories[0].postings[0].vendorRecordId, "vendor");
    });
    console.log(`PASS: ${count} expense-paid behavior checks; all fetches mocked.`);
})().catch(error => { console.error(error); process.exitCode = 1; });

