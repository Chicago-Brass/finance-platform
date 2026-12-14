export type Account = { code: string; name: string; normal_balance: "debit" | "credit" };
export type Line = {
  line_id: string;
  group_key?: string;
  rule_code?: string | null;
  payment_record_id?: string | null;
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
  reconciliation_basis?: "bank_statement" | "payment_date";
};
export type Workspace = {
  canManage: boolean;
  accounts: Account[];
  history: Omit<Session, "cleared">[];
  session: Session | null;
  lines: Line[];
};

export type StatementSummary = Omit<Session, "cleared">;
export type CompletedStatement = Session & { outstanding: Line[] | null };
export type StatementActivity = "reconciled" | "outstanding";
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

export type ReconciliationGroup = { key: string; lines: Line[]; amount: number };

export function groupReconciliationLines(lines: readonly Line[]): ReconciliationGroup[] {
  const groups = new Map<string, ReconciliationGroup>();
  for (const line of lines) {
    const key = line.group_key ?? `line/${line.line_id}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, lines: [], amount: 0 };
      groups.set(key, group);
    }
    group.lines.push(line);
    group.amount += line.amount_cents;
  }
  return [...groups.values()];
}

export type ClearingChange = { group: ReconciliationGroup; cleared: boolean };

export function applyClearingChanges(cleared: Session["cleared"], changes: ReadonlyMap<string, ClearingChange>) {
  if (!changes.size) return cleared;
  const result = { ...cleared };
  for (const change of changes.values()) {
    for (const line of change.group.lines) {
      if (change.cleared) result[line.line_id] = line;
      else delete result[line.line_id];
    }
  }
  return result;
}

export function reconciliationGroupStatus(group: ReconciliationGroup, cleared: Session["cleared"]) {
  const count = group.lines.filter(line => cleared[line.line_id]).length;
  return count === 0 ? "Outstanding" : count === group.lines.length ? "Cleared" : "Partly cleared";
}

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
  return { balance, difference: balance - session.ending_cents, count: groupReconciliationLines(cleared).length };
}
