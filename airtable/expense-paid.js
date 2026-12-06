// FIN Expense Invoice Paid - post fully paid card purchases to the ledger.
// Airtable inputs: invoiceRecordId, ledgerWebhookUrl. Secret: Dual Ledger Webhook Secret.
// See DOCS at bottom.

// ==================== CORE ====================

async function handleCardExpense(data, results) {
    if (data.invoiceType !== "AP" || ["AP - Product", "AP - Credit"].includes(data.vendorType) || data.invoice.getCellValueAsString(INVOICE_FIELDS.paymentStatus) !== "Fully Paid") return;
    const paymentIds = getLinkedRecords(data.invoice, INVOICE_FIELDS.payments).map(link => link.id);
    const payments = await readRecords(TABLES.payments, paymentIds, Object.values(PAYMENT_FIELDS));
    if (!payments.some(payment => ["CC - Amex", "CC - Visa"].includes(payment.getCellValueAsString(PAYMENT_FIELDS.method)))) return;
    const accounts = getLinkedRecords(data.invoice, INVOICE_FIELDS.accounts);
    if (accounts.length !== 1) throw new Error("Card-expense invoice must link exactly one debit account; no multi-account split is defined.");
    const [account] = await readRecords(TABLES.accounts, [accounts[0].id], Object.values(ACCOUNT_FIELDS));
    const debit = account.getCellValueAsString(ACCOUNT_FIELDS.number);
    if (!debit) throw new Error(`Account ${account.id} has no Account Number.`);
    const cents = moneyCents(data.invoice.getCellValue(INVOICE_FIELDS.amount), "Invoice Amount");
    const postings = invoicePosting(data, debit, "231.100", cents);
    for (const posting of postings) {
        posting.debitAccount = { recordId: account.id, number: debit };
        posting.paymentRecordIds = paymentIds;
    }
    results.push({ category: "Company credit-card purchase with NO vendor bill", tChartRow: 3, postings });
}

// ==================== UTILS ====================

const TABLES = { invoices: "tbldQXuqNEp8G5pfs", payments: "tblR61NG9i0giid28", accounts: "tblJ2RF8vlOhNMBKR" };
const INVOICE_FIELDS = {
    name: "fldMZyzqDidRujeZS",          // Invoice ID (primary display name)
    type: "fld9e6yDIv0PtBDV0",          // Invoice Type
    vendorTypeAP: "fldXwodwAuXLJt5rP",  // Vendor Type (AP)
    amount: "fldm5nXoW7MrwjkhW",        // Invoice Amount
    date: "fldSungTQU5nIEIvi",          // Invoice Date
    paymentStatus: "fldde9LpRBshHfqCE", // Payment Invoice Status, computed
    payments: "fldeNFOgl9OBHPlNm",      // Linked Payments
    accounts: "fldT5u0prSS8G1H4x",      // Linked Chart of Accounts
    purchaseOrders: "fldcIaoLYHgegP17m", // Related Purchase Order
    vendors: "fld77UN3hpnMagzkj",       // Linked Vendors (For both Expenses and Product Invoices)
    clients: "fld9aY5ze2BbaoWG5",       // Linked Client
    staff: "fldJXrFmx3Y6Szxa5",         // Linked Staff
    transactions: "fldxUmaAhUJjAGnrw",  // Linked Transaction
    branch: "fldt5PjqGDrINUYT5",        // Branch
    states: "fld3kO1XElo5S3Hhy",        // States & Sales Tax Rates
};

const PAYMENT_FIELDS = { method: "fldu02yC1LElzDabE" }; // Method - AP
const ACCOUNT_FIELDS = { number: "fldTjgAITNrJVCCWq" }; // Account Number

async function main(invoiceRecordId) {
    const data = await loadInvoiceData(invoiceRecordId);
    /** @type {any[]} */
    const results = [];
    await handleCardExpense(data, results);

    printResults(data, results);
    if (!results.length) return results;
    const entryDate = invoiceDate(data.invoice.getCellValue(INVOICE_FIELDS.date));
    if (!ledgerWebhookUrl) throw new Error("Map ledgerWebhookUrl to the deployed ledger-payment Edge Function URL.");
    const response = await postLedgerPayload({
        invoiceRecordId: data.invoice.id, eventType: "paid", entryDate,
        source: { tableId: TABLES.invoices, recordId: data.invoice.id, recordName: data.invoice.name },
        referenceNumber: data.invoice.id,
        categories: results.map(result => ({
            ruleCode: `EXP-${String(result.tChartRow - 1).padStart(2, "0")}`,
            transactionType: result.category, postings: result.postings,
        })),
    });
    printPostingResponse(response);
    return results;
}

async function loadInvoiceData(invoiceRecordId) {
    if (!invoiceRecordId) throw new Error("Map invoiceRecordId to the trigger's FIN Airtable record ID.");
    const invoice = await base.getTable(TABLES.invoices).selectRecordAsync(invoiceRecordId, { fields: Object.values(INVOICE_FIELDS) });
    if (!invoice) throw new Error(`Invoice not found: ${invoiceRecordId}`);
    const invoiceType = invoice.getCellValueAsString(INVOICE_FIELDS.type);
    const vendorType = invoice.getCellValueAsString(INVOICE_FIELDS.vendorTypeAP);
    return { invoice, invoiceType, vendorType };
}

async function readRecords(tableId, recordIds, fields) {
    const ids = [...new Set(recordIds)], records = [];
    for (let start = 0; start < ids.length; start += 100) {
        const batch = ids.slice(start, start + 100);
        const query = await base.getTable(tableId).selectRecordsAsync({ recordIds: batch, fields });
        const missing = batch.filter(id => !query.records.some(record => record.id === id));
        if (missing.length) throw new Error(`Missing linked records in ${tableId}: ${missing.join(", ")}`);
        records.push(...query.records);
    }
    return records;
}

function getLinkedRecords(record, fieldId) { return record.getCellValue(fieldId) || []; }

function moneyCents(value, label) {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label} is missing or is not a finite number.`);
    const [digits, exponent = "0"] = String(Math.abs(value)).split("e");
    const cents = Math.sign(value) * Math.round(Number(`${digits}e${Number(exponent) + 2}`));
    if (!Number.isSafeInteger(cents)) throw new Error(`${label} exceeds safe cent precision.`);
    return cents === 0 ? 0 : cents;
}

function invoiceDate(value) {
    if (!value) throw new Error("Invoice Date is required for posting.");
    if (value.length === 10) return value;
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) throw new Error("Invoice Date is invalid.");
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date).map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
}


function invoicePosting(data, debit, credit, cents) {
    if (cents < 0) throw new Error(`Invoice ${data.invoice.id} has a negative amount; this category does not define its negative posting treatment.`);
    if (!cents) return [];
    const invoice = data.invoice;
    /** @type {any} */
    const context = { invoiceRecordId: invoice.id, sourceRecordId: invoice.id, branch: [] };
    const branch = invoice.getCellValue(INVOICE_FIELDS.branch);
    if (branch) context.branch = [branch.name];
    for (const [name, field] of [["vendor", INVOICE_FIELDS.vendors], ["client", INVOICE_FIELDS.clients], ["staff", INVOICE_FIELDS.staff], ["transaction", INVOICE_FIELDS.transactions], ["po", INVOICE_FIELDS.purchaseOrders]]) {
        const ids = getLinkedRecords(invoice, field).map(link => link.id);
        context[`${name}RecordIds`] = ids;
        if (ids.length === 1) context[`${name}RecordId`] = ids[0];
    }
    const states = getLinkedRecords(invoice, INVOICE_FIELDS.states);
    context.stateRecordIds = states.map(link => link.id);
    context.stateNames = states.map(link => link.name);
    if (states.length === 1 && /^[A-Z]{2}$/.test(states[0].name)) context.stateCode = states[0].name;
    return [{ debitAccount: { number: debit }, creditAccount: { number: credit }, amount: (cents / 100).toFixed(2), ...context }];
}

async function postLedgerPayload(payload) {
    const response = await fetch(ledgerWebhookUrl, {
        method: "POST", headers: { "Content-Type": "application/json", "x-ledger-secret": input.secret("Dual Ledger Webhook Secret") },
        body: JSON.stringify(payload),
    });
    if (!response.ok) throw new Error(`Ledger webhook failed (${response.status}): ${await response.text()}`);
    return await response.json();
}

const { invoiceRecordId, ledgerWebhookUrl } = input.config();
await main(invoiceRecordId);

// ==================== HELPER ====================

function printResults(data, results) {
    const divider = "--------------------------------------------------------";
    const report = [divider, "EXPENSE INVOICE PAID SUMMARY", divider, `Invoice name: ${data.invoice.name}`, `Invoice ID: ${data.invoice.id}`, "Event: Payment Invoice Status = Fully Paid", `Invoice type: ${data.invoiceType || "(empty)"}`, `Vendor type: ${data.vendorType || "(empty)"}`, `Matched categories: ${results.length}`];
    for (const [index, result] of results.entries()) {
        report.push("", divider, `MATCH ${index + 1}`, divider, `Category: ${result.category}`, `T-Chart row: ${result.tChartRow}`);
        for (const posting of result.postings) {
            report.push(`Amount: ${posting.amount}`, `Debit account: ${posting.debitAccount.number}`, `Credit account: ${posting.creditAccount.number}`);
            for (const [key, label] of [["paymentRecordIds", "Payment ID"], ["vendorRecordIds", "Vendor ID"], ["clientRecordIds", "Client ID"], ["staffRecordIds", "Staff ID"], ["transactionRecordIds", "Transaction ID"], ["poRecordIds", "PO ID"], ["stateRecordIds", "State ID"]]) {
                for (const id of posting[key] || []) report.push(`${label}: ${id}`);
            }
        }
        if (!result.postings.length) report.push("Amount: 0.00", "No monetary posting.");
    }
    if (!results.length) report.push("", "No card expense category matched.");
    console.log(report.join("\n"));
}

function printPostingResponse(response) {
    const report = ["--------------------------------------------------------", "LEDGER RESULT", "--------------------------------------------------------"];
    for (const result of response.results || []) {
        report.push(`Rule: ${result.ruleCode}`, `Status: ${result.status}`);
        if (result.journalEntryId) report.push(`Journal ID: ${result.journalEntryId}`);
    }
    console.log(report.join("\n"));
}

/*
DOCS
PURPOSE / RUNTIME
  FIN Invoice Full Paid automation. CORE checks the category; UTILS reads/posts;
  HELPER formats logs. Native trigger: Payment Invoice Status = Fully Paid.
INPUTS / SECRET
  invoiceRecordId: FIN invoice record ID from the matching-record trigger.
  ledgerWebhookUrl: https://inzobaubbikyiekcfarj.supabase.co/functions/v1/ledger-payment
  Secret: Dual Ledger Webhook Secret.
SOURCE / MAPPING
  Category - Expenses row 3 / EXP-02. AP, neither AP - Product nor AP - Credit,
  computed Payment Invoice Status = Fully Paid, and a linked payment with
  Method - AP = CC - Amex or CC - Visa. No extra Sent or manual-status condition.
  Full Invoice Amount on Invoice Date, debit the single Linked Chart of Accounts,
  credit 231.100. This mapping assumes the invoice is fully paid by card; it does
  not allocate partial card/bank settlements. Multiple debit accounts fail.
DATA / NETWORK
  Native FIN reads by IDs. Read linked payments only after the invoice qualifies;
  read its debit account only after a card method matches. No Airtable writes.
  Invoice-owned paid event, separate from created and entry_requested; its audit
  link opens the invoice. Related payment IDs are structured refs; no notes.
  Zero is a no-op; missing, nonfinite or negative amounts fail. Round once to cents.
  One authenticated POST; no automatic retry. Exact replays deduplicate; changed
  financial payloads conflict. The receiver must support invoice eventType paid.
CHECK
  node airtable/check-expense-paid.cjs
*/
