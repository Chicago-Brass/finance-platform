// FIN Payment Sent - log matching approved T-Chart categories. Read-only.
// Airtable automation input: paymentRecordId. No PAT or external requests.
// See DOCS at bottom.

// ==================== CORE ====================
// Each category checks its filters, then handles and logs a match.

async function handleCustomerDeposit(data, results) {
    if (data.invoiceType !== "AR" || data.vendorType !== "AR - Product") return;
    const transactionsById = await loadTransactions(data);
    const paymentDate = data.payment.getCellValue(PAYMENT_FIELDS.date);
    const matches = data.invoices.filter(invoice => {
        const clearToPurchase = getLinkedRecords(invoice, INVOICE_FIELDS.transactions).some(link => transactionsById.get(link.id)?.getCellValueAsString(TRANSACTION_FIELDS.clearToPurchase) === "YES");
        if (!clearToPurchase) return false;
        const shipOutDate = parseFirstShipOutDate(invoice);
        if (shipOutDate && !paymentDate) throw new Error(`Payment Date is missing for shipment comparison with invoice ${invoice.id}.`);
        return !shipOutDate || paymentDate <= shipOutDate;
    });
    if (!matches.length) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "CUSTOMER DEPOSIT RECEIVED (before the order is processed)", tChartRow: 2,
        ...formatShipmentDetails(data, matches, transactionsById),
    });
}

async function handleCustomerPaymentAfterShipment(data, results) {
    if (data.invoiceType !== "AR" || data.vendorType !== "AR - Product") return;
    const transactionsById = await loadTransactions(data);
    const paymentDate = data.payment.getCellValue(PAYMENT_FIELDS.date);
    const matches = data.invoices.filter(invoice => {
        const clearToPurchase = getLinkedRecords(invoice, INVOICE_FIELDS.transactions).some(link => transactionsById.get(link.id)?.getCellValueAsString(TRANSACTION_FIELDS.clearToPurchase) === "YES");
        if (!clearToPurchase) return false;
        const shipOutDate = parseFirstShipOutDate(invoice);
        if (shipOutDate && !paymentDate) throw new Error(`Payment Date is missing for shipment comparison with invoice ${invoice.id}.`);
        return shipOutDate && paymentDate > shipOutDate;
    });
    if (!matches.length) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Customer payment AFTER the order shipped (credit-terms clients)", tChartRow: 3,
        ...formatShipmentDetails(data, matches, transactionsById),
    });
}

async function handleClientOverpayment(data, results) {
    if (data.invoiceType !== "AR" || data.vendorType !== "AR - Refund/Credit" || (data.payment.getCellValue(PAYMENT_FIELDS.overpaid) || 0) <= 1) return;
    const matches = data.invoices.filter(invoice => invoice.getCellValueAsString(INVOICE_FIELDS.application) === "Credit to Another Order");
    if (!matches.length) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Client OVERPAYS or pays with no invoice to apply it to", tChartRow: 4,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType, PAYMENT_FIELDS.overpaid], matches, [INVOICE_FIELDS.application]),
    });
}

async function handleSmallPaymentDifference(data, results) {
    const overpaidAmount = data.payment.getCellValue(PAYMENT_FIELDS.overpaid) || 0;
    if (data.invoiceType !== "AR" || data.vendorType !== "AR - Product" || overpaidAmount <= 0 || overpaidAmount >= 1) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Small short-pay / rounding difference written off", tChartRow: 5,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType, PAYMENT_FIELDS.overpaid]),
    });
}

async function handleClientCashRefund(data, results) {
    if (data.invoiceType !== "AR" || data.vendorType !== "AR - Refund/Credit") return;
    const matches = data.invoices.filter(invoice => invoice.getCellValueAsString(INVOICE_FIELDS.application) === "Cash Refund");
    if (!matches.length) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Refund to a client - by bank / check", tChartRow: 6,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType], matches, [INVOICE_FIELDS.application]),
    });
}

async function handleVendorBankPayment(data, results) {
    const { payment } = data;
    if (
        data.invoiceType !== "AP" ||
        data.vendorType !== "AP - Product" ||
        payment.getCellValueAsString(PAYMENT_FIELDS.recordType) !== "Regular Payment" ||
        !BANK_PAYMENT_METHODS.includes(payment.getCellValueAsString(PAYMENT_FIELDS.method))
    ) return;
    const matches = data.invoices.filter(invoice => getLinkedRecords(invoice, INVOICE_FIELDS.purchaseOrders).length > 0 || getLinkedRecords(invoice, INVOICE_FIELDS.vendors).length > 0);
    if (!matches.length) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Pay a vendor / bill from the bank (ACH, wire, check, Nickel, Wise)", tChartRow: 8,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType, PAYMENT_FIELDS.recordType, PAYMENT_FIELDS.method], matches, [INVOICE_FIELDS.purchaseOrders, INVOICE_FIELDS.vendors]),
    });
}

async function handleVendorCardPayment(data, results) {
    const { payment } = data;
    if (
        data.invoiceType !== "AP" ||
        data.vendorType !== "AP - Product" ||
        payment.getCellValueAsString(PAYMENT_FIELDS.recordType) !== "Regular Payment" ||
        !["CC - Amex", "CC - Visa"].includes(payment.getCellValueAsString(PAYMENT_FIELDS.method))
    ) return;
    const matches = data.invoices.filter(invoice => getLinkedRecords(invoice, INVOICE_FIELDS.purchaseOrders).length > 0 || getLinkedRecords(invoice, INVOICE_FIELDS.vendors).length > 0);
    if (!matches.length) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Pay a vendor with the company credit card", tChartRow: 9,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType, PAYMENT_FIELDS.recordType, PAYMENT_FIELDS.method], matches, [INVOICE_FIELDS.purchaseOrders, INVOICE_FIELDS.vendors]),
    });
}

async function handleCreditCardStatementPayment(data, results) {
    const { payment } = data;
    if (
        payment.getCellValueAsString(PAYMENT_FIELDS.recordType) !== "CC Batch Payment" ||
        !getLinkedRecords(payment, PAYMENT_FIELDS.miniPayments).length ||
        !data.paymentHasBankAccount
    ) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Pay the credit-card statement", tChartRow: 10,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.recordType, PAYMENT_FIELDS.miniPayments, PAYMENT_FIELDS.accounts]),
    });
}

async function handleVendorRefund(data, results) {
    if (data.invoiceType !== "AP" || data.vendorType !== "AP - Credit" || !data.paymentHasBankAccount) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Vendor sends us a refund", tChartRow: 14,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType, PAYMENT_FIELDS.accounts]),
        note: "Workbook filter does not check cash direction. A credit applied to an outgoing payment can also match.",
    });
}

async function handleStaffPayment(data, results) {
    if (data.invoiceType !== "AP" || data.vendorType !== "AP - Staff") return;
    const matches = data.invoices.filter(invoice =>
        getLinkedRecords(invoice, INVOICE_FIELDS.accounts).some(account => ["005.101", "005.003", "005.001"].includes(data.accountNumbersById.get(account.id) || "")) &&
        ["Partially Paid", "Fully Paid"].includes(invoice.getCellValueAsString(INVOICE_FIELDS.statusAP))
    );
    if (!matches.length) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Pay offshore / 1099 / owner staff (Wise, ACH)", tChartRow: 16,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType], matches, [INVOICE_FIELDS.accounts, INVOICE_FIELDS.statusAP]),
    });
}

async function handleLoanPayment(data, results) {
    if (data.invoiceType !== "AP" || data.vendorType !== "AP - Expenses (Non-Sales Tax)") return;
    const matches = data.invoices.filter(invoice =>
        getLinkedRecords(invoice, INVOICE_FIELDS.accounts).some(account => data.accountNumbersById.get(account.id) === "232.100")
    );
    if (!matches.length) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Loan payment (principal + interest)", tChartRow: 17,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType], matches, [INVOICE_FIELDS.accounts]),
    });
}

async function handleLineOfCreditDraw(data, results) {
    if (data.invoiceType !== "AR" || data.vendorType !== "AR - Non-Product") return;
    const matches = data.invoices.filter(invoice =>
        getLinkedRecords(invoice, INVOICE_FIELDS.accounts).some(account => data.accountNumbersById.get(account.id) === "231.200")
    );
    if (!matches.length) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Line of credit - borrow (draw)", tChartRow: 18,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType], matches, [INVOICE_FIELDS.accounts]),
    });
}

async function handleLineOfCreditRepayment(data, results) {
    if (data.invoiceType !== "AP" || data.vendorType !== "AP - Expenses (Non-Sales Tax)") return;
    const matches = data.invoices.filter(invoice =>
        getLinkedRecords(invoice, INVOICE_FIELDS.accounts).some(account => data.accountNumbersById.get(account.id) === "231.200")
    );
    if (!matches.length) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Line of credit - repay", tChartRow: 19,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType], matches, [INVOICE_FIELDS.accounts]),
    });
}

async function handleBankTransfer(data, results) {
    if (data.invoiceType !== "AP" || data.vendorType !== "AP - Expenses (Non-Sales Tax)" || !data.paymentHasBankAccount) return;
    const matches = data.invoices.filter(invoice =>
        getLinkedRecords(invoice, INVOICE_FIELDS.accounts).some(account => BANK_ACCOUNT_NUMBERS.includes(data.accountNumbersById.get(account.id) || ""))
    );
    if (!matches.length) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Move money between our own bank accounts", tChartRow: 20,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType, PAYMENT_FIELDS.accounts], matches, [INVOICE_FIELDS.accounts]),
    });
}

async function handleOwnerDistribution(data, results) {
    if (data.invoiceType !== "AP" || data.vendorType !== "AP - Expenses (Non-Sales Tax)") return;
    const matches = data.invoices.filter(invoice =>
        getLinkedRecords(invoice, INVOICE_FIELDS.accounts).some(account => data.accountNumbersById.get(account.id) === "316.100")
    );
    if (!matches.length) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Owner distribution paid", tChartRow: 21,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType], matches, [INVOICE_FIELDS.accounts]),
    });
}

async function handleOwnerContribution(data, results) {
    if (data.invoiceType !== "AR" || data.vendorType !== "AR - Non-Product") return;
    const matches = data.invoices.filter(invoice =>
        getLinkedRecords(invoice, INVOICE_FIELDS.accounts).some(account => data.accountNumbersById.get(account.id) === "311.200")
    );
    if (!matches.length) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Owner puts money into the company", tChartRow: 22,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType], matches, [INVOICE_FIELDS.accounts]),
    });
}

async function handleIncomeTaxPayment(data, results) {
    if (data.invoiceType !== "AP" || data.vendorType !== "AP - Expenses (Non-Sales Tax)") return;
    const matches = data.invoices.filter(invoice =>
        getLinkedRecords(invoice, INVOICE_FIELDS.accounts).some(account => ["242.100", "242.200"].includes(data.accountNumbersById.get(account.id) || ""))
    );
    if (!matches.length) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Income tax payment", tChartRow: 23,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType], matches, [INVOICE_FIELDS.accounts]),
    });
}

async function handleInsuranceClaimReceipt(data, results) {
    if (data.invoiceType !== "AR" || data.vendorType !== "AR - Non-Product") return;
    const matches = data.invoices.filter(invoice =>
        getLinkedRecords(invoice, INVOICE_FIELDS.accounts).some(account => data.accountNumbersById.get(account.id) === "122.100")
    );
    if (!matches.length) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Insurance claim payout received", tChartRow: 24,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType], matches, [INVOICE_FIELDS.accounts]),
    });
}

async function handleSecurityDepositPayment(data, results) {
    if (data.invoiceType !== "AP" || data.vendorType !== "AP - Expenses (Non-Sales Tax)") return;
    const matches = data.invoices.filter(invoice =>
        getLinkedRecords(invoice, INVOICE_FIELDS.accounts).some(account => data.accountNumbersById.get(account.id) === "143.200")
    );
    if (!matches.length) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Security deposit paid (lease)", tChartRow: 25,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType], matches, [INVOICE_FIELDS.accounts]),
    });
}

async function handleCreditCardRebate(data, results) {
    if (data.invoiceType !== "AR" || data.vendorType !== "AR - Non-Product") return;
    const invoiceLinesById = await loadInvoiceLines(data.invoices, data.accountNumbersById);
    const matches = data.invoices.map(invoice => ({
        invoice,
        lines: getLinkedRecords(invoice, INVOICE_FIELDS.lines).map(link => invoiceLinesById.get(link.id)).filter(line =>
            line?.getCellValueAsString(INVOICE_LINE_FIELDS.type) === "Non-Discount" &&
            getLinkedRecords(line, INVOICE_LINE_FIELDS.accounts).some(account => data.accountNumbersById.get(account.id) === "004.011")
        ),
    })).filter(match => match.lines.length > 0);
    if (!matches.length) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Credit-card rebate earned (cash back)", tChartRow: 28,
        ...formatRebateDetails(data, matches),
    });
}
// ==================== UTILS ====================
// Configuration, shared native data reads and the category runner.

const TABLES = {
    payments: "tblR61NG9i0giid28",
    invoices: "tbldQXuqNEp8G5pfs",
    lines: "tblV26TC0f6CKDneL",
    accounts: "tblJ2RF8vlOhNMBKR",
    transactions: "tblKAChQnBIblK2gS",
};

const PAYMENT_FIELDS = {
    vendorType: "fldJlmVZzUf5tuz0m",       // Vendor Type (includes override)
    vendorTypesAP: "fldXsmHPdtpkNKFun",    // Vendor Type AP (New), raw rollup
    vendorTypesAR: "fldRIZiZhwJb4rztx",    // Vendor Type AR (New), raw rollup

    type: "fldkoW3MMQEe0Lwm1",             // Invoice Type
    sent: "fld03L3JpNZBLauEC",             // Sent
    date: "fld0mYG8IMrDaNzdE",             // Payment Date
    recordType: "fldRT5cjyYzDUHMmm",       // Payment Record Type
    method: "fldu02yC1LElzDabE",           // Method - AP
    overpaid: "fldjsHZCoUYnnc2fV",         // Overpaid Amount
    accounts: "fldCIQSOdytBGi91S",         // Account to Pay/Receive
    invoices: "fldzPDwsJ1ZT2tVIs",         // Master Invoice Table
    miniPayments: "fldnR14dyPcbdOeap",     // Linked Mini-Payments from This Batch
};
const INVOICE_FIELDS = {
    application: "fld0uNpxg7XweQ9Xf",      // Method of Application
    accounts: "fldT5u0prSS8G1H4x",         // Linked Chart of Accounts
    purchaseOrders: "fldcIaoLYHgegP17m",   // Related Purchase Order
    vendors: "fld77UN3hpnMagzkj",          // Linked Vendors (For both Expenses and Product Invoices)
    statusAP: "fld2YNpvvqweloE6S",         // Invoice Status (AP), manual single select
    lines: "fldF0uqCMkPgwuIes",            // Invoice Lines
    transactions: "fldxUmaAhUJjAGnrw",     // Linked Transaction
    firstShipDate: "fldXs88CyaF07XyWv",    // First Ship Out Date (from Linked Transaction)
};
const INVOICE_LINE_FIELDS = { type: "fldchdpL3w2aXfm4P", accounts: "fldwr0Pfp8OHsNj5N" };
const ACCOUNT_FIELDS = { number: "fldTjgAITNrJVCCWq" };
const TRANSACTION_FIELDS = { clearToPurchase: "fldjOZT9rf3LKcNg8", scheduleRecordId: "fldhKMTtuFq1sm9Av" };
const BANK_ACCOUNT_NUMBERS = ["112.100", "0747", "112.200"];
const BANK_PAYMENT_METHODS = ["Nickel Check", "Wise", "Our ACH / Wire", "Vendor ACH / Wire", "Paper Check"];

function getLinkedRecords(record, fieldId) { return record.getCellValue(fieldId) || []; }

async function readRecords(tableId, recordIds, fields) {
    const ids = [...new Set(recordIds)];
    const records = [];
    for (let start = 0; start < ids.length; start += 100) {
        const batch = ids.slice(start, start + 100);
        const query = await base.getTable(tableId).selectRecordsAsync({ recordIds: batch, fields });
        const found = new Set(query.records.map(record => record.id));
        const missing = batch.filter(id => !found.has(id));
        if (missing.length) throw new Error(`Missing linked records in ${tableId}: ${missing.join(", ")}`);
        records.push(...query.records);
    }
    return records;
}

async function loadPaymentData(paymentRecordId) {
    if (!paymentRecordId) throw new Error("Map paymentRecordId to the trigger's Airtable record ID.");
    const payment = await base.getTable(TABLES.payments).selectRecordAsync(paymentRecordId, { fields: Object.values(PAYMENT_FIELDS) });
    if (!payment) throw new Error(`Payment not found: ${paymentRecordId}`);
    const vendorTypes = [...new Set([
        payment.getCellValue(PAYMENT_FIELDS.vendorTypesAP),
        payment.getCellValue(PAYMENT_FIELDS.vendorTypesAR),
    ].flat().filter(Boolean))];
    if (vendorTypes.length > 1) throw new Error(`Payment ${payment.id} has multiple Vendor Types: ${vendorTypes.join(", ")}. Correct the payment links before processing.`);
    const invoiceLinks = getLinkedRecords(payment, PAYMENT_FIELDS.invoices);
    return { payment, invoiceType: payment.getCellValueAsString(PAYMENT_FIELDS.type), vendorType: payment.getCellValueAsString(PAYMENT_FIELDS.vendorType), invoiceLinks, invoiceNames: new Map(invoiceLinks.map(link => [link.id, link.name])) };
}

async function loadInvoiceData(data) {
    const invoices = await readRecords(TABLES.invoices, data.invoiceLinks.map(link => link.id), Object.values(INVOICE_FIELDS));
    const ids = [...getLinkedRecords(data.payment, PAYMENT_FIELDS.accounts), ...invoices.flatMap(invoice => getLinkedRecords(invoice, INVOICE_FIELDS.accounts))].map(link => link.id);
    const accounts = await readRecords(TABLES.accounts, ids, Object.values(ACCOUNT_FIELDS));
    const accountNumbersById = new Map(accounts.map(account => [account.id, account.getCellValueAsString(ACCOUNT_FIELDS.number)]));
    const paymentHasBankAccount = getLinkedRecords(data.payment, PAYMENT_FIELDS.accounts).some(account => BANK_ACCOUNT_NUMBERS.includes(accountNumbersById.get(account.id) || ""));
    return { invoices, accountNumbersById, paymentHasBankAccount };
}

async function loadTransactions(data) {
    // Both shipment categories use the same transaction records.
    if (data.transactionsById) return data.transactionsById;
    const ids = data.invoices.flatMap(invoice => getLinkedRecords(invoice, INVOICE_FIELDS.transactions).map(link => link.id));
    const records = await readRecords(TABLES.transactions, ids, Object.values(TRANSACTION_FIELDS));
    data.transactionsById = new Map(records.map(record => [record.id, record]));
    return data.transactionsById;
}

async function loadInvoiceLines(invoices, accountNumbersById) {
    const ids = invoices.flatMap(invoice => getLinkedRecords(invoice, INVOICE_FIELDS.lines).map(link => link.id));
    const lines = await readRecords(TABLES.lines, ids, Object.values(INVOICE_LINE_FIELDS));
    const accountIds = lines.flatMap(line => getLinkedRecords(line, INVOICE_LINE_FIELDS.accounts).map(link => link.id)).filter(id => !accountNumbersById.has(id));
    const accounts = await readRecords(TABLES.accounts, accountIds, Object.values(ACCOUNT_FIELDS));
    for (const account of accounts) accountNumbersById.set(account.id, account.getCellValueAsString(ACCOUNT_FIELDS.number));
    return new Map(lines.map(line => [line.id, line]));
}

function parseFirstShipOutDate(invoice) {
    const value = invoice.getCellValueAsString(INVOICE_FIELDS.firstShipDate);
    if (!value) return "";
    // This lookup is limited to one M/D/YYYY date. Compare without a timezone shift.
    const [month, day, year] = value.split("/");
    return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

async function main(paymentRecordId) {
    const paymentData = await loadPaymentData(paymentRecordId);
    /** @type {any[]} */
    const results = [];
    if (!paymentData.payment.getCellValue(PAYMENT_FIELDS.sent)) {
        printResults(results, paymentData, "sent", "Sent is not checked.");
        return results;
    }
    const data = { ...paymentData, ...await loadInvoiceData(paymentData) };

    await handleCustomerDeposit(data, results);
    await handleCustomerPaymentAfterShipment(data, results);
    await handleClientOverpayment(data, results);
    await handleSmallPaymentDifference(data, results);
    await handleClientCashRefund(data, results);
    await handleVendorBankPayment(data, results);
    await handleVendorCardPayment(data, results);
    await handleCreditCardStatementPayment(data, results);
    await handleVendorRefund(data, results);
    await handleStaffPayment(data, results);
    await handleLoanPayment(data, results);
    await handleLineOfCreditDraw(data, results);
    await handleLineOfCreditRepayment(data, results);
    await handleBankTransfer(data, results);
    await handleOwnerDistribution(data, results);
    await handleOwnerContribution(data, results);
    await handleIncomeTaxPayment(data, results);
    await handleInsuranceClaimReceipt(data, results);
    await handleSecurityDepositPayment(data, results);
    await handleCreditCardRebate(data, results);

    const reason = !results.length && !data.vendorType ? "Payments.Vendor Type is blank; no vendor-specific category qualifies." : "";
    printResults(results, data, "sent", reason);
    return results;
}

await main(input.config().paymentRecordId);

// ==================== HELPER ====================
// Result details and console formatting only. No qualification or posting.

function formatFields(tableId, record, fieldIds) {
    const table = base.getTable(tableId);
    return Object.fromEntries(fieldIds.map(fieldId => [table.getField(fieldId).name, record.getCellValue(fieldId)]));
}

function formatInvoice(invoice, fieldIds) { return { invoiceRecordId: invoice.id, filters: formatFields(TABLES.invoices, invoice, fieldIds) }; }

function formatMatchDetails(data, paymentFieldIds = [], invoices = [], invoiceFieldIds = []) {
    const details = { paymentRecordId: data.payment.id, paymentFilters: formatFields(TABLES.payments, data.payment, paymentFieldIds) };
    return invoices.length ? { ...details, invoices: invoices.map(invoice => formatInvoice(invoice, invoiceFieldIds)) } : details;
}

function formatValue(value) {
    if (value == null || value === "") return "(empty)";
    if (typeof value === "boolean") return value ? "checked" : "unchecked";
    if (Array.isArray(value)) return value.length ? value.map(formatValue).join(", ") : "(empty)";
    if (typeof value === "object") return value.name;
    if (typeof value === "number") return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
    return String(value);
}

function printResults(results, data, eventType, reason = "") {
    const divider = "--------------------------------------------------------";
    const eventName = "Payment " + eventType.charAt(0).toUpperCase() + eventType.slice(1);
    const report = [divider, "PAYMENT SUMMARY", divider, `Payment ID: ${data.payment.id}`, `Event: ${eventName}`, `Matched categories: ${results.length}`];
    const addFields = fields => {
        for (const [name, value] of Object.entries(fields)) {
            if (name === "Linked Mini-Payments from This Batch") {
                report.push(`Linked mini-payment count: ${(value || []).length}`);
                continue;
            }
            for (const item of Array.isArray(value) && value.length ? value : [value]) report.push(`${name}: ${formatValue(item)}`);
        }
    };
    for (const [index, match] of results.entries()) {
        report.push("", divider, `MATCH ${index + 1}`, divider, `Category: ${match.category}`, `T-Chart row: ${match.tChartRow}`);
        const fields = Object.entries(match.paymentFilters).filter(([name]) => name !== "Sent" || eventType !== "sent");
        if (fields.length) {
            report.push("", "PAYMENT FILTERS");
            addFields(Object.fromEntries(fields));
        }
        for (const invoice of match.invoices || []) {
            report.push("", "INVOICE", `Invoice name: ${data.invoiceNames.get(invoice.invoiceRecordId) || "Unnamed invoice"}`, `Invoice ID: ${invoice.invoiceRecordId}`);
            addFields(invoice.filters);
            for (const line of invoice.lines || []) {
                report.push("", "INVOICE LINE", `Line ID: ${line.lineRecordId}`);
                addFields(line.filters);
            }
            for (const transaction of invoice.transactions || []) {
                report.push("", "TRANSACTION", `Transaction ID: ${transaction.transactionRecordId}`);
                addFields(transaction.filters);
            }
        }
        if (match.note) report.push("", "NOTES", `Note: ${match.note}`);
    }
    if (!results.length) report.push("", "No approved category matched.");
    if (reason) report.push(`Reason: ${reason}`);
    console.log(report.join("\n"));
}

function formatShipmentDetails(data, invoices, transactionsById) {
    const details = formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType, PAYMENT_FIELDS.date]);
    return {
        ...details, invoices: invoices.map(invoice => ({
            ...formatInvoice(invoice, [INVOICE_FIELDS.firstShipDate]),
            transactions: getLinkedRecords(invoice, INVOICE_FIELDS.transactions).map(link => ({ transactionRecordId: link.id, filters: formatFields(TABLES.transactions, transactionsById.get(link.id), Object.values(TRANSACTION_FIELDS)) })),
        }))
    };
}

function formatRebateDetails(data, matches) {
    const details = formatMatchDetails(data, [PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType]);
    return {
        ...details, invoices: matches.map(({ invoice, lines }) => ({
            ...formatInvoice(invoice, []),
            lines: lines.map(line => ({ lineRecordId: line.id, filters: formatFields(TABLES.lines, line, Object.values(INVOICE_LINE_FIELDS)) })),
        }))
    };
}

/*
DOCS

RUNTIME / INPUT
  FIN automation "Company Ledger / Payment Sent". Trigger: Payments.Sent checked.
  paymentRecordId (string): trigger record's FIN Payments Airtable record ID.
  No secrets. No external API, webhook, record writes or posting amounts.

READS
  Native selectRecordAsync / selectRecordsAsync, restricted to record IDs and fields.
  Payment -> Master Invoice Table -> Invoice Lines / Chart of Accounts / Transactions.
  Up to 100 IDs per selectRecordsAsync call. Missing linked records fail the run.
  No full-table scans. Invoice lines are loaded only for AR Non-Product payments.
  All conditions for an invoice category must pass on the SAME linked invoice.
  main() reads shared data and calls each category function in order.
  Each CORE function checks its filters and returns early when it does not qualify.
  After its filters pass, each CORE handler has data-pull / POST / response TODO comments.
  Only qualifying handlers push a matched result; HELPER only formats the results array.
  Multiple categories are allowed. Each category is logged once with all matching IDs.

SOURCE / LIMITATIONS
  T-Chart.xlsx, Category - Payment, white-background black-text Sent cells,
  refreshed 2026-10-29. Matching only; account directions/amount allocation come later.
  All Invoice Type and Vendor Type conditions use the Payments fields.
  Multiple distinct source Vendor Types cause an error before any handler runs.
  Rows 2/3: AR Product payment + linked transaction Clear to Purchase = YES.
  Compare Payment Date with the invoice's First Ship Out Date (from Linked Transaction).
  Blank shipment date or payment on/before shipment = deposit; payment after = row 3.
  Lookup values are M/D/YYYY text. Compare calendar days without timezone conversion.
  All 6,532 dated lookups checked on 2026-10-29 were valid M/D/YYYY values.
  A missing payment date for a dated shipment still fails. Update conversion if sync format changes.
  Row 20: user confirmed AP expense + invoice bank + payment bank on 2026-10-29.
  Different source/destination bank IDs are not an additional filter in this version.
  Row 24 requires account 122.100; if no linked account has that code it cannot match.
  Row 4 uses > $1 and row 5 uses > $0 and < $1, exactly as written. $1 is neither.
  Row 4 requires an AR credit invoice, so its title's no-invoice case cannot match.
  Row 14 now uses the payment Vendor Type AP - Credit. Mixed vendor types fail validation.
  No Sent/Cancel/Void precedence, $1 tolerance or historical date filter is invented.

LOGS / RETRIES
  Readable summary: payment ID, match count, category names, invoice names/IDs,
  and the qualifying filter values. Select metadata/colors and repeated Sent values
  are omitted. Shipment cases show payment/ship dates and related transaction IDs.
  Supabase posting is a TODO comment inside each handler; no network call is made.
  Native read errors propagate. No retries or external side effects.

LOCAL CHECK
  node airtable-automations/ledger-payment-sent/check.cjs
*/
