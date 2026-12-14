export const INVOICE_AMOUNT_RULES = new Set(["EXP-01", "EXP-11"]);
// shortcut: linked settlements still require a separate replay of the affected records.
export const DIRECT_INVOICE_AMOUNT_RULES = new Set(["EXP-03", "EXP-15", "EXP-32", "EXP-33", "EXP-35", "INV-07", "INV-08", "INV-10", "INV-12", "INV-15", "PAY-32"]);
// These rules allocate recorded cash. Settlement rules that consume credits or derive
// payments from invoice lines need their full dependency context before replay.
export const CASH_PAYMENT_AMOUNT_RULES = new Set([
  "EXP-02", "EXP-14", "EXP-16", "EXP-17", "EXP-27", "EXP-34", "EXP-36", "INV-13", "INV-16", "INV-17", "INV-18",
  "PAY-08", "PAY-12", "PAY-13", "PAY-20", "PAY-21", "PAY-23", "PAY-24", "PAY-27", "PAY-29", "PAY-30", "STK-07",
]);

export const INVOICE_LINE_AMOUNT_RULES = new Set(["EXP-05", "EXP-06", "EXP-07", "EXP-09", "EXP-13", "PAY-10"]);
export const INVOICE_LINE_PAYMENT_AMOUNT_RULES = new Set(["EXP-18", "EXP-19", "EXP-20", "EXP-21", "EXP-23", "EXP-26"]);
