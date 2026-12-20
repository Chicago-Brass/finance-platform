import { LOAN_TABLE, LOAN_LINK_FIELDS } from "./loan-record.ts";
import { MANUAL_TABLE, MANUAL_FIELDS } from "./manual-journal.ts";
import { OPS_BASE, OPS_LINE, OPS_LINE_LEDGER } from "./ops-po-line.ts";
import { RETURN_MTA_BASE, RETURN_MTA_TABLE, RETURN_MTA_LEDGER } from "./schedule-mta.ts";
import { FIN } from "./fin-tables.ts";

type Controls = { reference: string; reverse: string; reverseDate: string; cancelled?: string };

// The daily dispatcher only accepts FIN owners. Inventory has separate posting controls.
export const POSTING_FIELDS = {
  [LOAN_TABLE]: LOAN_LINK_FIELDS,
  [MANUAL_TABLE]: { reference: MANUAL_FIELDS.reference, reverse: MANUAL_FIELDS.cancelled, reverseDate: MANUAL_FIELDS.reverseDate },
  tblrnXm1HN9y6HPxY: { reference: "fldjKkpuYD0wdISuL", reverse: "fld4Yt3NM58rdq8h7", reverseDate: "fldGuMWL4ZaEikHBW" }, // Shipping Records
  [FIN.payments]: { reference: "fldpPZv5Pj6cjqC2Z", reverse: "fldNtEQiswXd8mODj", reverseDate: "fldXItbQ15eokPT0P" }, // Payments
  [FIN.invoices]: { reference: "fld1j9TIbgYCLbBSX", reverse: "fldOZh1NZmJi9tqkb", reverseDate: "fld1SzFreZ84owLgq", cancelled: "fldbovm1ab4HOZDBe" }, // Invoices
  [FIN.lines]: { reference: "fldk9ztOCDg1VIZx8", reverse: "fldEN2QtqnbyNjjDW", reverseDate: "fld5t7Tr5qraHGWP8" }, // Invoice Lines
  tbl1LgiUYt7Gc492d: { reference: "fld95GSC4nPFhu1vp", reverse: "fldnTDkZ6w2HdA3g0", reverseDate: "fldqX6PQbMnOCbTWC", cancelled: "fldtR0eFChr1XDIoN" }, // Prepay Expenses/Bad Debt
  tblC0dbO5UMXzHma9: { reference: "fldpEeJxfQncYjD6j", reverse: "fld421jsytudCyW6u", reverseDate: "fldroh8valB06yEvQ" }, // Depreciation Table
} as const satisfies Record<string, Controls>;

// Only actual journal owners support writeback and source-owned reversals.
export const LINK_FIELDS = {
  ...POSTING_FIELDS,
  [MANUAL_TABLE]: { ...POSTING_FIELDS[MANUAL_TABLE], posted: MANUAL_FIELDS.posted },
  [OPS_LINE]: { ...OPS_LINE_LEDGER, base: OPS_BASE },
  [RETURN_MTA_TABLE]: { ...RETURN_MTA_LEDGER, base: RETURN_MTA_BASE },
} as const satisfies Record<string, Controls & { base?: string; posted?: string }>;

export function isLedgerSource(tableId: unknown, recordId: unknown) {
  return typeof tableId === "string" && Object.hasOwn(LINK_FIELDS, tableId) &&
    typeof recordId === "string" && /^rec[A-Za-z0-9]{14}$/.test(recordId);
}
