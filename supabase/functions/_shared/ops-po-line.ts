export const OPS_BASE = "appHRH3XsxSDnNc6u";
export const OPS_LINE = "tblWJa1fBZ5N3Gr2R";
export const OPS_LINE_LEDGER = {
  reference: "fldRSf0UoCVwQEVYu",
  reverse: "fldXO0mOsft92BcAA",
  reverseDate: "fldYiduwip2i6setZ",
} as const;

export const OPS_TRANSACTION = "tblRSC6kMedF14TWn";
export function isReturnTransaction(type: unknown, returnFlag: unknown) {
  return type === "Return Transaction" || returnFlag === "Return Transaction";
}
