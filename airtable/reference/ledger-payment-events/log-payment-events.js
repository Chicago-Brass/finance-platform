// FIN payment events - log approved cancellation, return and reconciliation categories.
// Airtable automation inputs: paymentRecordId, eventType. Read-only. See DOCS below.

// ==================== CORE ====================
// Each category checks its filters, then handles and logs a match.

async function handleClientPaymentCancelled(data, results) {
    const { payment, eventType, invoiceType, vendorType } = data;
    if (
        eventType !== "cancelled" ||
        !payment.getCellValue(PAYMENT_FIELDS.cancelled) ||
        invoiceType !== "AR" ||
        vendorType !== "AR - Product" ||
        !payment.getCellValue(PAYMENT_FIELDS.sent)
    ) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Client payment voided / bounced", tChartRow: 7,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.cancelled, PAYMENT_FIELDS.sent, PAYMENT_FIELDS.type, PAYMENT_FIELDS.vendorType]),
        note: "Reversal account is unresolved: Customer Deposits (221.100) or AR (121.100). Category logging only.",
    });
}

async function handleVendorPaymentCancelledOrReturned(data, results) {
    const { payment, eventType, invoiceType } = data;
    let eventField;
    if (eventType === "cancelled") eventField = PAYMENT_FIELDS.cancelled;
    if (eventType === "returned") eventField = PAYMENT_FIELDS.returned;
    if (!eventField || !payment.getCellValue(eventField) || invoiceType !== "AP") return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Vendor payment cancelled / returned", tChartRow: 13,
        ...formatMatchDetails(data, [eventField, PAYMENT_FIELDS.type]),
    });
}

async function handleBankReconciliationDifference(data, results) {
    const { payment, eventType } = data;
    if (
        eventType !== "reconciled" ||
        !payment.getCellValue(PAYMENT_FIELDS.reconciled) ||
        (payment.getCellValue(PAYMENT_FIELDS.discrepancy) || 0) === 0
    ) return;

    // TODO: Pull the additional data needed for this category.
    // TODO: Send the POST request to Supabase.
    // TODO: Check the response and report success or failure.
    results.push({
        category: "Bank reconciliation rounding difference", tChartRow: 27,
        ...formatMatchDetails(data, [PAYMENT_FIELDS.reconciled, PAYMENT_FIELDS.discrepancy]),
    });
}
// ==================== UTILS ====================
// Configuration, shared native data reads and the category runner.

const TABLES = { payments: "tblR61NG9i0giid28" };
const PAYMENT_FIELDS = {
    vendorType: "fldJlmVZzUf5tuz0m",       // Vendor Type (includes override)
    vendorTypesAP: "fldXsmHPdtpkNKFun",    // Vendor Type AP (New), raw rollup
    vendorTypesAR: "fldRIZiZhwJb4rztx",    // Vendor Type AR (New), raw rollup

    sent: "fld03L3JpNZBLauEC",             // Sent
    cancelled: "fldpmVZHFDVYEhUvo",        // Cancel Payment
    returned: "fldRvZLik2A6g0KVd",         // Return Payment (AP)
    reconciled: "fldFpyRR8rlLXE4WO",       // Reconciled
    discrepancy: "fldo8tnQ820K5aYyv",      // Reconciled Amount Discrepancy
    type: "fldkoW3MMQEe0Lwm1",             // Invoice Type
};
async function loadPaymentData(paymentRecordId) {
    if (!paymentRecordId) throw new Error("Map paymentRecordId to the trigger's Airtable record ID.");
    const payment = await base.getTable(TABLES.payments).selectRecordAsync(paymentRecordId, { fields: Object.values(PAYMENT_FIELDS) });
    if (!payment) throw new Error(`Payment not found: ${paymentRecordId}`);
    const vendorTypes = [...new Set([
        payment.getCellValue(PAYMENT_FIELDS.vendorTypesAP),
        payment.getCellValue(PAYMENT_FIELDS.vendorTypesAR),
    ].flat().filter(Boolean))];
    if (vendorTypes.length > 1) throw new Error(`Payment ${payment.id} has multiple Vendor Types: ${vendorTypes.join(", ")}. Correct the payment links before processing.`);
    return { payment, invoiceType: payment.getCellValueAsString(PAYMENT_FIELDS.type), vendorType: payment.getCellValueAsString(PAYMENT_FIELDS.vendorType) };
}

async function main(paymentRecordId, eventType) {
    if (!["cancelled", "returned", "reconciled"].includes(eventType)) throw new Error("Set eventType to cancelled, returned or reconciled for this automation.");
    const data = { ...await loadPaymentData(paymentRecordId), eventType };
    /** @type {any[]} */
    const results = [];

    await handleClientPaymentCancelled(data, results);
    await handleVendorPaymentCancelledOrReturned(data, results);
    await handleBankReconciliationDifference(data, results);

    printResults(results, data, eventType, results.length ? "" : getNoMatchReason(data));
    return results;
}

const { paymentRecordId, eventType } = input.config();
await main(paymentRecordId, eventType);

// ==================== HELPER ====================
// Result details and console formatting only. No qualification or posting.

function getNoMatchReason(data) {
    const { payment, eventType, invoiceType } = data;
    let reason = "No approved category qualifies for this payment's Invoice Type.";
    if (eventType === "cancelled" && !payment.getCellValue(PAYMENT_FIELDS.cancelled)) reason = "Cancel Payment is not checked.";
    if (eventType === "returned" && !payment.getCellValue(PAYMENT_FIELDS.returned)) reason = "Return Payment (AP) is not checked.";
    if (eventType === "reconciled") reason = "Reconciled Amount Discrepancy is zero.";
    if (eventType === "reconciled" && !payment.getCellValue(PAYMENT_FIELDS.reconciled)) reason = "Reconciled is not checked.";
    if (eventType === "cancelled" && payment.getCellValue(PAYMENT_FIELDS.cancelled) && invoiceType === "AR") {
        reason = "Payments.Vendor Type is not AR - Product.";
        if (!payment.getCellValue(PAYMENT_FIELDS.sent)) reason = "AR cancellation requires Sent checked.";
    }
    return reason;
}

function formatFields(tableId, record, fieldIds) {
    const table = base.getTable(tableId);
    return Object.fromEntries(fieldIds.map(fieldId => [table.getField(fieldId).name, record.getCellValue(fieldId)]));
}

function formatMatchDetails(data, paymentFieldIds) {
    return { paymentRecordId: data.payment.id, paymentFilters: formatFields(TABLES.payments, data.payment, paymentFieldIds) };
}

function formatValue(value) {
    if (value == null) return "(empty)";
    if (typeof value === "boolean") return value ? "checked" : "unchecked";
    if (typeof value === "number") return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
    return value.name;
}

function printResults(results, data, eventType, reason = "") {
    const divider = "--------------------------------------------------------";
    const eventName = "Payment " + eventType.charAt(0).toUpperCase() + eventType.slice(1);
    const report = [divider, "PAYMENT SUMMARY", divider, `Payment ID: ${data.payment.id}`, `Event: ${eventName}`, `Matched categories: ${results.length}`];
    for (const [index, match] of results.entries()) {
        report.push("", divider, `MATCH ${index + 1}`, divider, `Category: ${match.category}`, `T-Chart row: ${match.tChartRow}`, "", "PAYMENT FILTERS");
        for (const [name, value] of Object.entries(match.paymentFilters)) report.push(`${name}: ${formatValue(value)}`);
        if (match.note) report.push("", "NOTES", `Note: ${match.note}`);
    }
    if (!results.length) report.push("", "No approved category matched.");
    if (reason) report.push(`Reason: ${reason}`);
    console.log(report.join("\n"));
}

/*
DOCS

RUNTIME / INPUTS
  FIN native Airtable automations. Read-only category logging.
  paymentRecordId (string): triggering Payments Airtable record ID.
  eventType (fixed string): cancelled, returned or reconciled, matching the automation.
  No secrets, API requests, webhook, record writes or ledger postings.

FILTERS / OWNERSHIP
  FIN Payments owns event checkboxes, Invoice Type and Vendor Type.
  Multiple distinct source Vendor Types cause an error before any handler runs.
  cancelled: Cancel Payment checked + AP -> T-Chart row 13.
  cancelled: Cancel Payment checked + AR + Vendor Type AR - Product + Sent checked -> row 7.
  returned: Return Payment (AP) checked + AP -> row 13.
  reconciled: Reconciled checked + Reconciled Amount Discrepancy != 0 -> row 27.
  Each run checks only its configured event, even if other event checkboxes are checked.
  Event category routing reads only the triggering payment; no invoice reads are needed.
  Missing input or payment fails. Native read errors propagate; no retries.

LIMITATIONS / LOGS
  Row 7's Customer Deposits versus AR reversal account remains unresolved and is logged.
  No account allocation, event history, duplicate prevention or reversal posting is invented.
  Manual AP status discounts and credit-link events require their separate automations.
  main() reads shared data and calls each category function in order.
  Each CORE function checks its filters and returns early when it does not qualify.
  After its filters pass, each CORE handler has data-pull / POST / response TODO comments.
  Only qualifying handlers push a matched result; no network call is made.
  The logger formats the results array and shows event, payment ID and relevant filter values.
  Logged values are native checkboxes, select objects or numbers; no invoice formatter is needed.

LOCAL CHECK
  node airtable-automations/ledger-payment-events/check.cjs
*/
