import type { TransactionSql } from "npm:postgres@3.4.9";
import { LOAN_TABLE } from "./loan-record.ts";

const INVOICES = "tbldQXuqNEp8G5pfs";
const PAYMENTS = "tblR61NG9i0giid28";
export const AMOUNT_SNAPSHOT_FIELDS: Readonly<Record<string, { amount: string; snapshot: string }>> = {
  [INVOICES]: { amount: "fldm5nXoW7MrwjkhW", snapshot: "fldIQUSA3CtINvcs1" },
  [PAYMENTS]: { amount: "fldhP2S68pT3XkZmX", snapshot: "fld4AFbT2TYCcP1Fn" },
  tblV26TC0f6CKDneL: { amount: "fldkhhHCD2qKD71rI", snapshot: "fldnFlk1K93bUEkFz" },
  tblC0dbO5UMXzHma9: { amount: "fld58fd0YHB0YRxC1", snapshot: "fldmuE49dDm8bi89m" },
  tbl1LgiUYt7Gc492d: { amount: "fld5NmFxp9Dhza6BK", snapshot: "fld8noZ9LUSkSumh7" },
  [LOAN_TABLE]: { amount: "fldlmirevuxGTADLP", snapshot: "fld3jXmLUniWWqR3K" },
};

const invoiceReceivable = new Set(["INV-10", "INV-12", "INV-15"]);
const invoicePayable = new Set(["EXP-01", "EXP-03", "EXP-11", "EXP-15", "EXP-33", "EXP-35", "INV-07", "INV-08", "PAY-32", "EXP-32"]);
const invoiceCredits = new Set(["INV-08", "EXP-32"]);

interface SnapshotLine {
  rule: string;
  account: string;
  cents: string;
  bank: boolean;
  card: boolean;
}

function verifiedAmount(table: string, sourceCents: number, lines: SnapshotLine[]): boolean {
  const net = (line: SnapshotLine) => Number(line.cents);
  const sum = (rows: SnapshotLine[]) => rows.reduce((total, line) => total + net(line), 0);
  if (table === INVOICES) {
    // Applied credits settle the receivable and do not change the original invoice amount.
    const face = lines.filter(line => invoiceReceivable.has(line.rule) && line.account === "121.100" ||
      invoicePayable.has(line.rule) && line.account === "211.100");
    return sourceCents !== 0 && new Set(face.map(line => line.rule)).size === 1 &&
      face.reduce((total, line) => total + net(line) * (line.account === "121.100" ? 1 : -1), 0) === sourceCents &&
      face.every(line => Math.sign(net(line)) === (line.account === "121.100" || invoiceCredits.has(line.rule) ? 1 : -1));
  }
  if (table === PAYMENTS) {
    const cash = lines.filter(line => line.bank || line.card);
    if (!cash.length) return sourceCents === 0 && lines.every(line => line.rule === "PAY-11" && line.account === "211.100");
    const rules = new Set(lines.map(line => line.rule));
    if (rules.size === 1 && rules.has("PAY-09")) {
      const bank = cash.filter(line => line.bank && !line.card);
      const card = cash.filter(line => line.card);
      return new Set(bank.map(line => line.account)).size === 1 && new Set(card.map(line => line.account)).size === 1 &&
        Math.abs(sum(bank)) === Math.abs(sourceCents) && sum(bank) + sum(card) === 0;
    }
    const total = sum(cash);
    const cardNet = cash.every(line => line.card &&
      (line.rule === "PAY-27" ? net(line) > 0 : line.rule === "EXP-14" && net(line) < 0));
    return total !== 0 && Math.abs(total) === Math.abs(sourceCents) &&
      new Set(cash.map(line => line.account)).size === 1 &&
      (cardNet || cash.every(line => Math.sign(net(line)) === Math.sign(total)));
  }
  return sourceCents !== 0 && lines.reduce((total, line) => total + Math.max(0, net(line)), 0) === Math.abs(sourceCents);
}

export async function provenPostedAmount(tx: TransactionSql, table: string, journalIds: string[], sourceAmount: unknown, discount?: unknown): Promise<number | undefined> {
  if (typeof sourceAmount !== "number" || !Number.isFinite(sourceAmount) || !journalIds.length) return;
  const [digits, exponent = "0"] = String(Math.abs(sourceAmount)).split("e");
  const cents = Math.sign(sourceAmount) * Math.round(Number(`${digits}e${Number(exponent) + 2}`));
  if (!Number.isSafeInteger(cents)) return;
  const lines = await tx<SnapshotLine[]>`select e.rule_code as rule, l.account_code as account,
    ((l.debit-l.credit)*100)::bigint::text as cents, a.is_bank as bank, a.subtype='credit_card' as card
    from public.journal_lines l join public.journal_entries e on e.id=l.entry_id
    join public.accounts a on a.code=l.account_code where l.entry_id=any(${journalIds}::uuid[])`;
  if (table === INVOICES && lines.some(line => line.rule === "STK-04A" || line.rule === "STK-04B")) {
    // The invoice amount includes the discount. The AP accrual is gross before PAY-10.
    const payable = lines.filter(line => line.account === "211.100");
    if (cents < 0 && discount === 0 && payable.length &&
        payable.every(line => line.rule === "STK-04A" && Number(line.cents) > 0) &&
        payable.reduce((total, line) => total - Number(line.cents), 0) === cents)
      return cents / 100;
    if (!payable.length || payable.some(line =>
      !["STK-04A", "STK-04B"].includes(line.rule) || Number(line.cents) >= 0)) return;
    if (typeof discount !== "number" || !Number.isFinite(discount) || discount > 0 || cents <= 0) return;
    const gross = payable.reduce((total, line) => total - Number(line.cents), 0);
    if (Number.isSafeInteger(gross) && Math.abs(gross + discount * 100 - sourceAmount * 100) < 0.5000001)
      return cents / 100;
    return;
  }
  if (lines.length && verifiedAmount(table, cents, lines)) return cents / 100;
}
