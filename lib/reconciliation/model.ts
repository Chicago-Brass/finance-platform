export type Account = { code: string; name: string; normal_balance: "debit" | "credit" };
export type Line = {
  line_id: string;
  entry_number: number;
  entry_date: string;
  description: string;
  counterparty: string;
  vendor?: string;
  vendor_type?: string | null;
  client?: string;
  invoice_ids?: string[];
  payment_date?: string | null;
  reference_number: string;
  amount_cents: number;
  audit_link: string | null;
  reversal: boolean;
};
export type Session = {
  id: string;
  account_code: string;
  statement_start: string;
  statement_end: string;
  opening_cents: number;
  ending_cents: number;
  cleared: Record<string, Line>;
  finished_at: string | null;
};
export type Workspace = {
  canManage: boolean;
  accounts: Account[];
  history: Omit<Session, "cleared">[];
  session: Session | null;
  lines: Line[];
};

export type StatementSummary = Omit<Session, "cleared">;
export type AccountSummary = Pick<Account, "code" | "name"> & {
  ledger_cents: number;
  last_statement_end: string | null;
  last_ending_cents: number | null;
  unreconciled_count: number;
  unreconciled_cents: number;
};
export type ReconciliationOverview = {
  canManage: boolean;
  accounts: AccountSummary[];
  draft: StatementSummary | null;
  history: StatementSummary[];
  historyCount: number;
};
export const historyPageSize = 25;

export function linkedInvoiceUrls(ids: string[] = []) {
  return [...new Set(ids)].filter(id => /^rec[a-z0-9]{14}$/i.test(id))
    .map(id => `https://airtable.com/app0Q1UMEdUeWl538/tbldQXuqNEp8G5pfs/${id}`);
}

export function statementCents(value: string) {
  const input = value.trim();
  const match = /^(-?)(\d{1,12})(?:\.(\d{1,2}))?$/.exec(input);
  if (!match) throw new RangeError("Enter a valid balance with up to two decimal places.");
  return (match[1] ? -1 : 1) * (Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0")));
}

export function reconciliationTotals(session: Pick<Session, "cleared" | "opening_cents" | "ending_cents">) {
  const cleared = Object.values(session.cleared);
  const balance = session.opening_cents + cleared.reduce((sum, row) => sum + row.amount_cents, 0);
  return { balance, difference: balance - session.ending_cents, count: cleared.length };
}
