// Stable FIN table/field IDs. Field names for filterByFormula are resolved from the live schema.
export { FIN_BASE } from "../_shared/ledger-links.ts";
import { LOAN_TABLE, LOAN_LINK_FIELDS } from "../_shared/loan-record.ts";
import { LINK_FIELDS, REVERSE_FIELDS } from "../_shared/ledger-links.ts";
import { MANUAL_TABLE, MANUAL_FIELDS, INVOICE_MANUAL_FIELD } from "../_shared/manual-journal.ts";
export { MANUAL_TABLE, MANUAL_FIELDS, MANUAL_LINE_TABLE, MANUAL_LINE_FIELDS, INVOICE_MANUAL_FIELD } from "../_shared/manual-journal.ts";

export const POSTING_FIELDS = {
  [LOAN_TABLE]: LOAN_LINK_FIELDS,
  [MANUAL_TABLE]: { reference: MANUAL_FIELDS.reference, ...REVERSE_FIELDS[MANUAL_TABLE] },
  tblrnXm1HN9y6HPxY: { reference: LINK_FIELDS.tblrnXm1HN9y6HPxY.reference, ...REVERSE_FIELDS.tblrnXm1HN9y6HPxY },
  tblR61NG9i0giid28: { reference: LINK_FIELDS.tblR61NG9i0giid28.reference, ...REVERSE_FIELDS.tblR61NG9i0giid28 },
  tbldQXuqNEp8G5pfs: { reference: LINK_FIELDS.tbldQXuqNEp8G5pfs.reference, ...REVERSE_FIELDS.tbldQXuqNEp8G5pfs, cancelled: "fldbovm1ab4HOZDBe" },
  tblV26TC0f6CKDneL: { reference: LINK_FIELDS.tblV26TC0f6CKDneL.reference, ...REVERSE_FIELDS.tblV26TC0f6CKDneL },
  tbl1LgiUYt7Gc492d: { reference: LINK_FIELDS.tbl1LgiUYt7Gc492d.reference, ...REVERSE_FIELDS.tbl1LgiUYt7Gc492d, cancelled: "fldtR0eFChr1XDIoN" },
  tblC0dbO5UMXzHma9: { reference: LINK_FIELDS.tblC0dbO5UMXzHma9.reference, ...REVERSE_FIELDS.tblC0dbO5UMXzHma9 },
} as const;

export const paymentSentFields = {
  "TABLES": {
    "payments": "tblR61NG9i0giid28",
    "invoices": "tbldQXuqNEp8G5pfs",
    "accounts": "tblJ2RF8vlOhNMBKR",
    "lines": "tblV26TC0f6CKDneL"
  },
  "PAYMENT_FIELDS": {
    "name": "fld0WzELo8ivaRfEb",
    "amount": "fldhP2S68pT3XkZmX",
    "reference": "fldxjaur2SnqKmRfN",
    "methodAR": "fldICKCPwydpwAPL1",
    "vendorType": "fldJlmVZzUf5tuz0m",
    "vendorTypesAP": "fldXsmHPdtpkNKFun",
    "vendorTypesAR": "fldRIZiZhwJb4rztx",
    "type": "fldkoW3MMQEe0Lwm1",
    "sent": "fld03L3JpNZBLauEC",
    "returned": "fldRvZLik2A6g0KVd",
    "date": "fld0mYG8IMrDaNzdE",
    "recordType": "fldRT5cjyYzDUHMmm",
    "method": "fldu02yC1LElzDabE",
    "overpaid": "fldjsHZCoUYnnc2fV",
    "accounts": "fldCIQSOdytBGi91S",
    "invoices": "fldzPDwsJ1ZT2tVIs",
    "miniPayments": "fldnR14dyPcbdOeap"
  },
  "LINE_FIELDS": {
    "amount": "fldkhhHCD2qKD71rI",
    "manualAmount": "fldDQEYI5WrVMmmMU",
    "accounts": "fldwr0Pfp8OHsNj5N",
    "invoices": "fldZpOBUbuVJbuaOG",
    "type": "fldchdpL3w2aXfm4P",
    "discountStatus": "fldU0H6S3D9uAFwBs"
  },
  "INVOICE_FIELDS": {
    "amount": "fldm5nXoW7MrwjkhW",
    "totalPaid": "fldjIeCk9utD91Rq6",
    "remaining": "fldnPvmnWzmfgBq3m",
    "lines": "fldF0uqCMkPgwuIes",
    "name": "fldMZyzqDidRujeZS",
    "rebateTotal": "fldyTbRUtFof1IByi",
    "sourceCredits": "fldQ6CZ4bMQjpCKoh",
    "creditsApplied": "fldtVpTc9y7AtQNx0",
    "discountTotal": "fldsPglrh1E185nU4",
    "paymentStatus": "fldde9LpRBshHfqCE",
    "amountToPay": "fldNqZMZsZfRPiRFp",
    "clients": "fld9aY5ze2BbaoWG5",
    "staff": "fldJXrFmx3Y6Szxa5",
    "branch": "fldt5PjqGDrINUYT5",
    "states": "fld3kO1XElo5S3Hhy",
    "application": "fld0uNpxg7XweQ9Xf",
    "accounts": "fldT5u0prSS8G1H4x",
    "purchaseOrders": "fldcIaoLYHgegP17m",
    "vendors": "fld77UN3hpnMagzkj",
    "transactions": "fldxUmaAhUJjAGnrw",
    "firstShipDate": "fldXs88CyaF07XyWv"
  },
  "CREDIT_FIELDS": {
    "name": "fldMZyzqDidRujeZS",
    "type": "fld9e6yDIv0PtBDV0",
    "vendorTypeAP": "fldXwodwAuXLJt5rP",
    "available": "fldREWnrJBr5DqkBB",
    "recipientInvoices": "fldkLsua8jujHnXWQ"
  },
  "ACCOUNT_FIELDS": {
    "number": "fldTjgAITNrJVCCWq"
  },
  "CREDIT_CARD_ACCOUNT": {
    "recordId": "receFCwcrEx4SXLST",
    "number": "231.100"
  },
  "BANK_ACCOUNT_NUMBERS": [
    "112.100",
    "0747",
    "112.200"
  ],
  "BANK_PAYMENT_METHODS": [
    "Nickel Check",
    "Wise",
    "Our ACH / Wire",
    "Vendor ACH / Wire",
    "Paper Check"
  ]
} as const;

export const paymentEventsFields = {
  "TABLES": {
    "payments": "tblR61NG9i0giid28",
    "accounts": "tblJ2RF8vlOhNMBKR",
    "invoices": "tbldQXuqNEp8G5pfs"
  },
  "ACCOUNT_FIELDS": {
    "number": "fldTjgAITNrJVCCWq"
  },
  "PAYMENT_FIELDS": {
    "name": "fld0WzELo8ivaRfEb",
    "amount": "fldhP2S68pT3XkZmX",
    "date": "fld0mYG8IMrDaNzdE",
    "reference": "fldxjaur2SnqKmRfN",
    "method": "fldu02yC1LElzDabE",
    "methodAR": "fldICKCPwydpwAPL1",
    "accounts": "fldCIQSOdytBGi91S",
    "cancelledDate": "fldsRLo5cO8fSdut8",
    "reconciledDate": "fldnw5Y6ATOWrhNJq",
    "invoices": "fldzPDwsJ1ZT2tVIs",
    "vendorType": "fldJlmVZzUf5tuz0m",
    "vendorTypesAP": "fldXsmHPdtpkNKFun",
    "vendorTypesAR": "fldRIZiZhwJb4rztx",
    "cancelled": "fldpmVZHFDVYEhUvo",
    "reconciled": "fldFpyRR8rlLXE4WO",
    "discrepancy": "fldo8tnQ820K5aYyv",
    "type": "fldkoW3MMQEe0Lwm1"
  },
  "INVOICE_FIELDS": {
    "name": "fldMZyzqDidRujeZS",
    "amountToPay": "fldNqZMZsZfRPiRFp",
    "firstShipDate": "fldXs88CyaF07XyWv",
    "clients": "fld9aY5ze2BbaoWG5",
    "branch": "fldt5PjqGDrINUYT5"
  }
} as const;


export const INVOICE_BRANCH_FIELDS = {
  employeeBranch: "fldSHm0sXlVswhqs4",
  branch: "fldt5PjqGDrINUYT5",
  transactionBranch: "fld6GLWMhIBoHt6OL",
  securingBranch: "fld77J1UXfKXyeJgo",
} as const;

export const expenseFields = {
  "TABLES": {
    "invoices": "tbldQXuqNEp8G5pfs",
    "lines": "tblV26TC0f6CKDneL",
    "accounts": "tblJ2RF8vlOhNMBKR"
  },
  "INVOICE_FIELDS": {
    "name": "fldMZyzqDidRujeZS",
    "type": "fld9e6yDIv0PtBDV0",
    "vendorType": "fldXwodwAuXLJt5rP",
    "createEntry": "fldFrvGncUen39hBY",
    "prepaid": "fldckuYNfSzBXq0AX",
    "amount": "fldm5nXoW7MrwjkhW",
    "date": "fldSungTQU5nIEIvi",
    "lines": "fldF0uqCMkPgwuIes",
    "accounts": "fldT5u0prSS8G1H4x",
    "payments": "fldeNFOgl9OBHPlNm",
    "vendors": "fld77UN3hpnMagzkj",
    "clients": "fld9aY5ze2BbaoWG5",
    "staff": "fldJXrFmx3Y6Szxa5",
    "transactions": "fldxUmaAhUJjAGnrw",
    "purchaseOrders": "fldcIaoLYHgegP17m",
    ...INVOICE_BRANCH_FIELDS,
    "states": "fld3kO1XElo5S3Hhy"
  },
  "LINE_FIELDS": {
    "amount": "fldkhhHCD2qKD71rI",
    "accounts": "fldwr0Pfp8OHsNj5N",
    "invoices": "fldZpOBUbuVJbuaOG"
  },
  "ACCOUNT_FIELDS": {
    "number": "fldTjgAITNrJVCCWq"
  }
} as const;

export const paidExpenseFields = {
  "TABLES": {
    "invoices": "tbldQXuqNEp8G5pfs",
    "payments": "tblR61NG9i0giid28",
    "accounts": "tblJ2RF8vlOhNMBKR"
  },
  "INVOICE_FIELDS": {
    "name": "fldMZyzqDidRujeZS",
    "type": "fld9e6yDIv0PtBDV0",
    "vendorType": "fldXwodwAuXLJt5rP",
    "status": "fldde9LpRBshHfqCE",
    "amount": "fldm5nXoW7MrwjkhW",
    "date": "fldSungTQU5nIEIvi",
    "accounts": "fldT5u0prSS8G1H4x",
    "payments": "fldeNFOgl9OBHPlNm",
    "vendors": "fld77UN3hpnMagzkj",
    "clients": "fld9aY5ze2BbaoWG5",
    "staff": "fldJXrFmx3Y6Szxa5",
    "transactions": "fldxUmaAhUJjAGnrw",
    "purchaseOrders": "fldcIaoLYHgegP17m",
    "branch": "fldt5PjqGDrINUYT5",
    "states": "fld3kO1XElo5S3Hhy"
  },
  "PAYMENT_FIELDS": {
    "accounts": "fldCIQSOdytBGi91S"
  },
  "ACCOUNT_FIELDS": {
    "number": "fldTjgAITNrJVCCWq"
  }
} as const;

export const depreciationFields = {
  "TABLE": "tblC0dbO5UMXzHma9",
  "FIELDS": {
    "name": "fld9isGL0VoPVdkeU",
    "date": "fldQ299tE4wJB4SmH",
    "assets": "fldLXqVZ4TUaxq8kF",
    "reportingAccount": "fld4nFRSDfa69ARie",
    "amount": "fld58fd0YHB0YRxC1"
  }
} as const;

export const prepayFields = {
  "TABLE": "tbl1LgiUYt7Gc492d",
  "FIELDS": {
    "name": "fldBuTnJqQ5ymPhRt",
    "date": "fldXoWjXIrS76p84x",
    "invoices": "fldg3040Hc1Z6AQoe",
    "amount": "fld5NmFxp9Dhza6BK"
  },
  "INVOICES": "tbldQXuqNEp8G5pfs",
  "BRANCH": "fldt5PjqGDrINUYT5"
} as const;

export const LOAN_INVOICE_LINKS = {loan: "fldb10Ii6QnjYHTId", monthlyLoan: "fldSLnSA4FTOm6spx"} as const;

export const CARD_LIABILITY_ACCOUNTS = ["231.101", "231.102"] as const;
export const CARD_REBATE_INCOME = "010.001";

// Current Expense chart entry points. Native automation field groups above remain unchanged.
export const expenseWorkerFields = {
  TABLES: { ...expenseFields.TABLES, payments: paymentSentFields.TABLES.payments, prepay: prepayFields.TABLE, depreciation: depreciationFields.TABLE, purchaseOrders: "tblKYrjzqdjVydWwf" },
  INVOICE_FIELDS: { ...expenseFields.INVOICE_FIELDS, ...LOAN_INVOICE_LINKS, paymentProportion: "fld9UHq6aOrCVzmwL", manualJournals: INVOICE_MANUAL_FIELD, discountTotal: "fldsPglrh1E185nU4", status: "fld2YNpvvqweloE6S", cancelled: "fldbovm1ab4HOZDBe", prepayLogs: "fldINdIcixfdPbgw0", noVendorBill: "fldYZBfXWpNCWd0sg",
    lineFreight: "fldkYIjJT4WPz46eR", poFreight: "fldYDH7AJbrrPZpt9", poTotal: "fldGhQCySbyUOXQIG" },
  PURCHASE_ORDER_FIELDS: { invoices: "fldMH4h278hsKVkLB", type: "fldU7VrLhERezq4UY", transactions: "fldLKPkMDlN5hT8T5" },
  LINE_FIELDS: { ...expenseFields.LINE_FIELDS, status: "fldmIVFZRPfKf0QoX", vendorType: "fldflW5cKyjNYB0SJ" },
  PAYMENT_FIELDS: {
    name: paymentSentFields.PAYMENT_FIELDS.name, amount: paymentSentFields.PAYMENT_FIELDS.amount,
    reference: paymentSentFields.PAYMENT_FIELDS.reference, date: paymentSentFields.PAYMENT_FIELDS.date,
    sent: paymentSentFields.PAYMENT_FIELDS.sent, accounts: paymentSentFields.PAYMENT_FIELDS.accounts,
    invoices: paymentSentFields.PAYMENT_FIELDS.invoices, cancelled: paymentEventsFields.PAYMENT_FIELDS.cancelled,
    recordType: paymentSentFields.PAYMENT_FIELDS.recordType, method: paymentSentFields.PAYMENT_FIELDS.method,
  },
  PREPAY_FIELDS: { ...prepayFields.FIELDS, cancelled: "fldtR0eFChr1XDIoN" },
  DEPRECIATION_FIELDS: depreciationFields.FIELDS,
  ACCOUNT_FIELDS: expenseFields.ACCOUNT_FIELDS,
} as const;

// Current Invoice Entry chart. Shipping links use the actual tables exposed by FIN.
export const invoiceWorkerFields = {
  TABLES: { invoices: paymentSentFields.TABLES.invoices, accounts: paymentSentFields.TABLES.accounts, payments: paymentSentFields.TABLES.payments,
    shipping: "tblrnXm1HN9y6HPxY", mtas: "tblDhJAJFVYBQ4plD", transactions: "tblKAChQnBIblK2gS" },
  INVOICE_FIELDS: {
    ...LOAN_INVOICE_LINKS,
    manualJournals: INVOICE_MANUAL_FIELD,
    type: "fld9e6yDIv0PtBDV0", vendorTypeAP: "fldXwodwAuXLJt5rP", vendorTypeAR: "fldbMLaxgnu81a0O0",
    kind: "fld11boAS4dCyyuZW", cancelled: "fldbovm1ab4HOZDBe", prepaid: "fldckuYNfSzBXq0AX",
    amount: "fldm5nXoW7MrwjkhW", paymentProportion: "fld9UHq6aOrCVzmwL", date: "fldSungTQU5nIEIvi", accounts: "fldT5u0prSS8G1H4x",
    freight: "fld7NZi8HXnSEfZyN",
    coordination: "fldeikkZvNv5M1rTe",
    payments: "fldeNFOgl9OBHPlNm", originalCreditPayment: "fldaM48U1oEQRnI4Z", ...INVOICE_BRANCH_FIELDS, vendors: "fld77UN3hpnMagzkj",
    clients: "fld9aY5ze2BbaoWG5", staff: "fldJXrFmx3Y6Szxa5", transactions: "fldxUmaAhUJjAGnrw",
    purchaseOrders: "fldcIaoLYHgegP17m", states: "fld3kO1XElo5S3Hhy",
  },
  PAYMENT_FIELDS: { ...expenseWorkerFields.PAYMENT_FIELDS, generatedCredits: "fldTFJk0nOKA1Us6O" },
  SHIPPING_FIELDS: { shipped: "fldT5SpQIhqNKSpsq", date: "fldGfOdjTKM2AqznR",
    mtas: "fldkAdTo7X05U5HuJ", transactions: "fldOG66uC3CWkKSAO" },
  TRANSACTION_FIELDS: { invoices: "fldm8qyxxm7LQMvuB", number: "fldF3GSkEg033ncMH", type: "fldCRUjUEAJbxVgVf", branch: "fldAJSuXdZEY64gqN" },
  MTA_FIELDS: { amount: "fldElYiiX73vjQxDC", legacyAmount: "fldfkUx44zs8bTvB2", transactions: "fld6RupcJ9OHRhYIz", branch: "fldio1eQK3rm26DJW", states: "fldUDSoJo5Iu3Yx1G" },
  ACCOUNT_FIELDS: paymentSentFields.ACCOUNT_FIELDS,
} as const;

export const LOAN_RECORDS = {
  table: LOAN_TABLE,
  active: "fldk1Y4gfDNrO52TB", setup: "fldrsVgq6aES8MAwC",
  amount: "fldlmirevuxGTADLP", date: "fldFozTUwll0ts68R", overrideDate: "fldRdxE2XIJkuqvi6",
  sourceInvoice: "fldqMkFVesvh3im6j", account: "fldt0XQ8WwN7NipB5", asset: "fldzvG0dNLr4tvjjC",
  cashSetup: "(AR) Received Money - Paid by Month", purchaseSetup: "(AP) Purchase - Paid by Month",
  assetTable: "tbl9wba5yruYzxl0D", assetAccount: "fldyNah0gqcEs4hHq", accountType: "fldn2hcwLvb0faqxH",
} as const;

export const LOAN_SOURCE_FIELDS = [LOAN_RECORDS.active, LOAN_RECORDS.setup, LOAN_RECORDS.amount, LOAN_RECORDS.date,
  LOAN_RECORDS.overrideDate, LOAN_RECORDS.sourceInvoice, LOAN_RECORDS.account, LOAN_RECORDS.asset] as const;

// Payment categories use their actual owning invoice, line or payment as the source.
export const paymentWorkerFields = {
  TABLES: { ...paymentSentFields.TABLES, projects: "tbl6Urjf7xGOwJ18c" },
  PROJECT_FIELDS: { branch: "fldpNyR3WOka0n44P" },
  INVOICE_FIELDS: { ...invoiceWorkerFields.INVOICE_FIELDS,
    discountTotal: expenseWorkerFields.INVOICE_FIELDS.discountTotal,
    lineFreight: expenseWorkerFields.INVOICE_FIELDS.lineFreight, poFreight: expenseWorkerFields.INVOICE_FIELDS.poFreight,
    poTotal: expenseWorkerFields.INVOICE_FIELDS.poTotal,
    project: "fldpCSEZNsP9ZXqlj",
    lines: paymentSentFields.INVOICE_FIELDS.lines, status: paymentSentFields.INVOICE_FIELDS.paymentStatus, application: paymentSentFields.INVOICE_FIELDS.application,
    creditsApplied: paymentSentFields.INVOICE_FIELDS.creditsApplied, sourceCredits: paymentSentFields.INVOICE_FIELDS.sourceCredits,
    creditAvailable: "fldREWnrJBr5DqkBB" },
  PAYMENT_FIELDS: { ...expenseWorkerFields.PAYMENT_FIELDS, type: paymentSentFields.PAYMENT_FIELDS.type,
    miniPayments: paymentSentFields.PAYMENT_FIELDS.miniPayments },
  LINE_FIELDS: { ...paymentSentFields.LINE_FIELDS, appliedDate: "fldsFZDt02KMY4hq1" },
  ACCOUNT_FIELDS: paymentSentFields.ACCOUNT_FIELDS,
} as const;

const settlementFields = paymentWorkerFields.PAYMENT_FIELDS;
const settlementControls = POSTING_FIELDS[paymentWorkerFields.TABLES.payments];
export const LINKED_SETTLEMENT_FIELDS = [
    settlementFields.date, settlementFields.sent, settlementFields.recordType,
    settlementFields.cancelled, settlementFields.accounts, settlementControls.reverse, settlementControls.reverseDate,
] as const;
