import type { Sql, TransactionSql } from "npm:postgres@3.4.9";

// FIN Loan Records own funding journals and their unified references.
export const LOAN_TABLE = "tblzYDob4qF6Kha8u";
export const LOAN_LINK_FIELDS = {
  reference: "fldXgKbJShp36SOzq", reverse: "fldU7bIHpLpKokP5w", reverseDate: "fldqDuvGZjq0gP1Ik",
} as const;

export function postedLoanOpeningLines(tx: TransactionSql, loanId: string) {
  return tx<{ account_code: string; cents: string }[]>`
    select l.account_code, (l.credit * 100)::bigint::text as cents
    from ledger_private.opening_balance_batches b
    join public.journal_entries e on e.id = b.journal_id and e.status = 'posted'
    join public.journal_lines l on l.entry_id = e.id
    where l.airtable_record_id = ${loanId} and l.credit > 0`;
}

export function readLoanOpening(sql: Sql) {
  return (loanId: string) => sql.begin(async tx => {
    await tx`set transaction read only`;
    await tx`set local role service_role`;
    return postedLoanOpeningLines(tx, loanId);
  });
}
